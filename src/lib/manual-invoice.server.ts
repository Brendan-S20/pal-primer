import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_ORG_TIMEZONE, orgToday } from "@/lib/org-day";
import { addDaysToDay } from "@/lib/reclean";
import { invoiceRef } from "@/lib/invoice-labels";
import { newInvoice } from "@/lib/db-insert";
import { effectiveTaxRateBps, invoiceTotals } from "@/lib/sales-tax";
import { manualLinesProblem, manualSubtotalCents } from "@/lib/invoice-lines";
import { saveNotFinished } from "@/lib/portal-error";

/** One line of a hand-made invoice. `amountCents` is the line total, below
 *  zero for a discount (total only, never a visit or an add-on); a line
 *  with a quantity also carries the price of one, and the database holds the
 *  two together (invoice_line_items_total_is_quantity_times_unit). */
export type ManualInvoiceItem = {
  description: string;
  amountCents: number;
  quantity?: number;
  unitAmountCents?: number;
  /** The visit this line bills. Written as invoice_line_items.visit_id, which
   *  is what keeps the billing run from billing the visit again (#605). */
  visitId?: string;
  /** The pending add-on charge this line bills. It is marked invoiced against
   *  the line, so the billing run no longer picks it up. */
  addonChargeId?: string;
};

/** Insert an open invoice and its lines for a client the caller has already
 *  checked belongs to `orgId`. Shared by the New invoice dialog and by
 *  invoicing a quote's one-time charges, so both date the invoice on the
 *  org's day, apply its payment terms, and write it all or nothing. */
export async function insertManualInvoice(
  supabase: SupabaseClient<any>,
  p: {
    orgId: string;
    /** Null when nobody signed in made it: a client buying in the portal. */
    userId: string | null;
    clientId: string;
    items: ManualInvoiceItem[];
    notes?: string;
    /** What the activity log calls it: "manual invoice", "invoice for Q-1001". */
    activityLabel?: string;
    /** The days the invoice covers. Today when not given. */
    period?: { start: string; end: string };
    /** One per New invoice dialog. A second call with the same key returns
     *  the invoice the first one made (#607). */
    creationKey?: string;
  },
): Promise<{ invoiceId: string; totalCents: number; taxCents: number }> {
  const linked = p.items.some((i) => i.visitId || i.addonChargeId);
  if (linked) {
    const { checkInvoiceLinks } = await import("@/lib/visit-invoicing.server");
    await checkInvoiceLinks(supabase, p.orgId, p.clientId, p.items);
  }
  // A minus line is a discount and is part of the subtotal (#653). The same
  // rules the form and the server function apply, again here, because a
  // quote's one-time charges reach this without either.
  const problem = manualLinesProblem(p.items);
  if (problem) throw new Error(problem);
  const subtotal = manualSubtotalCents(p.items);
  const nowIso = new Date().toISOString();
  // Due date = issued date + the org's payment terms. (A DB trigger also
  // fills due_on for paths that don't set it, e.g. the generate RPCs.)
  //
  // Both dates are the ORG's day. They were the UTC day, so an invoice made
  // at 8 PM in California was dated tomorrow and due a day late.
  const { data: org } = await supabase
    .from("organizations")
    .select("invoice_net_days, timezone, sales_tax_rate_bps, sales_tax_label")
    .eq("id", p.orgId)
    .single();
  // Sales tax, by the same rule the billing run's set_invoice_totals applies:
  // the org's rate unless the client is exempt, snapshotted onto the invoice,
  // on the whole subtotal, rounded once. At the default rate of 0 the totals
  // below are exactly the subtotal, which is what this path always wrote.
  const { data: taxClient } = await supabase
    .from("clients")
    .select("tax_exempt")
    .eq("id", p.clientId)
    .maybeSingle();
  const totals = invoiceTotals(
    subtotal,
    effectiveTaxRateBps(
      (org as { sales_tax_rate_bps?: number | null } | null)?.sales_tax_rate_bps,
      (taxClient as { tax_exempt?: boolean | null } | null)?.tax_exempt,
    ),
    (org as { sales_tax_label?: string | null } | null)?.sales_tax_label,
  );
  const total = totals.totalCents;
  const today = orgToday(org?.timezone || DEFAULT_ORG_TIMEZONE);
  const netDays = org?.invoice_net_days ?? 15;
  const dueOn = addDaysToDay(today, netDays);
  // Every row names every column. The lines used to be one bulk insert in
  // which a row with no quantity left it out, and a bulk insert writes NULL,
  // not the default, into a column another row names: "Full groom x1 +
  // Add-on x2" failed on quantity NOT NULL (#606).
  const lines = p.items.map((i) => ({
    description: i.description,
    amount_cents: i.amountCents,
    quantity: i.quantity ?? 1,
    unit_amount_cents: i.quantity !== undefined ? i.unitAmountCents! : null,
    visit_id: i.visitId ?? null,
    addon_charge_id: i.addonChargeId ?? null,
  }));
  // The invoice, its lines and its add-on claims in one transaction. The
  // number is taken from the org's counter when the invoice row goes in, so
  // anything that fails after that has to roll the counter back with it, or
  // every failed save skips a number (#606).
  const { data: invoiceId, error: iErr } = await supabase.rpc("create_manual_invoice", {
    _invoice: newInvoice({
      organization_id: p.orgId,
      client_id: p.clientId,
      kind: "postpaid",
      status: "open",
      subtotal_cents: totals.subtotalCents,
      tax_rate_bps: totals.taxRateBps,
      tax_cents: totals.taxCents,
      tax_label: totals.taxLabel,
      total_cents: total,
      period_start: p.period?.start ?? today,
      period_end: p.period?.end ?? today,
      issued_at: nowIso,
      due_on: dueOn,
      notes: p.notes ?? "Manual invoice",
      creation_key: p.creationKey ?? null,
    }),
    _lines: lines,
  });
  if (iErr) throw saveNotFinished("insertManualInvoice", iErr);

  const { logActivity } = await import("@/lib/activity.server");
  await logActivity(supabase, {
    orgId: p.orgId,
    clientId: p.clientId,
    actorUserId: p.userId,
    ...(p.userId ? {} : { actorLabel: "Client portal" }),
    kind: "invoice.created",
    summary: `Created ${p.activityLabel ?? "manual invoice"} ${await invoiceRef(supabase, String(invoiceId))} for $${(total / 100).toFixed(2)}`,
  });
  return { invoiceId: invoiceId as string, totalCents: total, taxCents: totals.taxCents };
}
