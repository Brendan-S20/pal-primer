// Direct-against-Stripe reconciliation for tenant invoices paid via Checkout.
// The Connect webhook (/api/public/hooks/stripe) is the real-time path; this
// module is the fallback that survives webhook misconfiguration: it reads the
// invoice's checkout session on the org's connected account and applies the
// same paid-state transition. Safe to call repeatedly and concurrently with
// the webhook — the status flip is an atomic claim, so only one writer
// records the payment.
import type { SupabaseClient } from "@supabase/supabase-js";
import { platformFeeCents } from "@/lib/platform-fee";
import { withPassThroughFees } from "@/lib/radar-fee";
import { passedThroughFeeCents } from "@/lib/tap-to-pay";
import { tipFromMetadata, tipMetadata } from "@/lib/tips";
import { errorTag } from "@/lib/error-tag";
import { pageReadRefused, saveNotFinished } from "@/lib/portal-error";

type MarkPaidArgs = {
  invoiceId: string;
  organizationId: string;
  /**
   * Money applied to the INVOICE — not the Stripe charge amount, when the two
   * differ. A pass-through charge is base + surcharge, and only the base is a
   * payment against what was owed. Callers pass `invoiceAppliedCents(...)`.
   */
  amountCents: number;
  /**
   * The processing fee recovered from the payer, alongside `amountCents` rather
   * than inside it. Recorded so it can be reported as fee recovery and never as
   * revenue. Absent on every pre-surcharge caller, which is correct: those
   * charges had none.
   */
  surchargeCents?: number;
  /**
   * The tip the payer added, alongside `amountCents` exactly as the surcharge
   * is: a gratuity is not a payment against what was owed, and folding it in
   * would over-credit the invoice and count the tip as revenue in every figure
   * that sums `amount_cents`. Absent on every caller that cannot carry one.
   */
  tipCents?: number;
  currency: string;
  paymentIntentId: string | null;
  checkoutSessionId?: string | null;
  raw: unknown;
};

/** Flip an invoice to paid, record the payment, and queue the receipt email.
 *  Returns false when another writer (webhook or reconcile) already claimed
 *  the flip — the caller must not record anything in that case. */
export async function markInvoicePaidFromStripe(
  supabaseAdmin: SupabaseClient,
  args: MarkPaidArgs,
): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const { data: claimed, error } = await supabaseAdmin
    .from("invoices")
    .update({ status: "paid", paid_at: nowIso, stripe_payment_intent_id: args.paymentIntentId })
    .eq("id", args.invoiceId)
    .neq("status", "paid")
    .select("id, client_id");
  if (error) throw saveNotFinished("markInvoicePaidFromStripe", error);
  if (!claimed || claimed.length === 0) return false;
  const clientId = (claimed[0] as { client_id: string | null }).client_id;

  // BUILD-6: record WHICH account took this money, at the moment it was taken.
  const { collectingOrgIdFor } = await import("@/lib/stripe-connect.server");
  const collectedBy = await collectingOrgIdFor(args.organizationId);

  // Who the tip is for, when there is one: the tech on the most recent
  // completed visit billed on this invoice (tip_staff_for_invoice, in
  // 20260929030000). Best-effort -- a lookup failure records the tip with
  // nobody against it, which the invoice and the reports still show, rather
  // than losing the payment row over a payroll nicety.
  const tipCents = Math.max(0, Math.floor(args.tipCents ?? 0));
  let tipStaffId: string | null = null;
  if (tipCents > 0) {
    try {
      const { data: staffId, error: tipErr } = await (supabaseAdmin as any).rpc(
        "tip_staff_for_invoice",
        { _invoice_id: args.invoiceId },
      );
      if (tipErr) throw pageReadRefused(tipErr, "markInvoicePaidFromStripe");
      tipStaffId = typeof staffId === "string" && staffId ? staffId : null;
    } catch (e) {
      console.warn("tip attribution failed; recording the tip unattributed", args.invoiceId, e);
    }
  }

  const paymentRow = {
    organization_id: args.organizationId,
    collected_by_organization_id: collectedBy,
    invoice_id: args.invoiceId,
    amount_cents: args.amountCents,
    surcharge_cents: args.surchargeCents ?? 0,
    tip_cents: tipCents,
    tip_staff_id: tipStaffId,
    currency: args.currency,
    status: "succeeded",
    stripe_checkout_session_id: args.checkoutSessionId ?? null,
    stripe_payment_intent_id: args.paymentIntentId,
    paid_at: nowIso,
    raw_event: JSON.parse(JSON.stringify(args.raw ?? null)),
  };
  const { error: payErr } = await supabaseAdmin.from("payments").insert(paymentRow);
  if (payErr) {
    // This insert used to discard its result, and the silence hid a money bug.
    //
    // `payments_pi_unique` is UNIQUE on stripe_payment_intent_id. The
    // payment_intent.payment_failed handler already writes a row keyed on that
    // intent when a card is declined — and the Payment Element lets the payer
    // retry on the SAME intent, which then succeeds. The invoice flips to paid,
    // this insert violates the index, and with the error unread the function
    // returned true: invoice paid, money in the bank, and NO succeeded payment
    // row, so the amount is missing from every revenue figure permanently.
    //
    // One intent is one payment, so the earlier `failed` row is the same
    // payment and is promoted rather than duplicated. An upsert cannot express
    // this: the index is PARTIAL (`WHERE stripe_payment_intent_id IS NOT NULL`)
    // and ON CONFLICT inference needs the predicate, which supabase-js does not
    // expose.
    if (payErr.code === "23505" && args.paymentIntentId) {
      const { error: promoteErr } = await supabaseAdmin
        .from("payments")
        .update({
          status: "succeeded",
          amount_cents: paymentRow.amount_cents,
          surcharge_cents: paymentRow.surcharge_cents,
          tip_cents: paymentRow.tip_cents,
          tip_staff_id: paymentRow.tip_staff_id,
          paid_at: nowIso,
          raw_event: paymentRow.raw_event,
        })
        .eq("stripe_payment_intent_id", args.paymentIntentId);
      if (promoteErr) {
        console.error(
          "payment row exists for this intent but could not be promoted to succeeded",
          args.paymentIntentId,
          promoteErr,
        );
      }
    } else {
      // Deliberately not thrown. The invoice claim above already succeeded, so
      // throwing would leave the invoice paid AND make Stripe retry into a
      // no-op claim that skips this insert entirely — strictly worse. Loud log
      // instead, because the ledger is now short by this payment.
      console.error(
        "invoice marked paid but the payments row failed to insert",
        args.invoiceId,
        args.paymentIntentId,
        payErr,
      );
    }
  }

  // Activity timeline: payments are meaningful changes (spec). Service-role
  // write, so the actor is the payment processor, not a user.
  try {
    const { logActivity } = await import("@/lib/activity.server");
    const { invoiceRef } = await import("@/lib/invoice-labels");
    const ref = await invoiceRef(supabaseAdmin, args.invoiceId);
    await logActivity(supabaseAdmin, {
      orgId: args.organizationId,
      clientId,
      actorLabel: "Stripe",
      kind: "payment.received",
      summary:
        `Payment of $${((args.amountCents + (args.surchargeCents ?? 0) + tipCents) / 100).toFixed(2)} received for invoice ${ref}` +
        (args.surchargeCents
          ? ` (includes $${(args.surchargeCents / 100).toFixed(2)} card processing)`
          : "") +
        (tipCents > 0 ? ` (includes a $${(tipCents / 100).toFixed(2)} tip)` : ""),
    });
  } catch (e) {
    console.warn("payment activity log failed", e);
  }

  if (clientId) {
    try {
      const { enqueueAppEmail } = await import("@/lib/email/enqueue.server");
      await enqueueAppEmail({
        organizationId: args.organizationId,
        clientId,
        templateName: "payment-received",
        notifyKey: "notify_email_payment_received",
        idempotencyKey: `receipt-${args.invoiceId}`,
        templateData: {
          amountCents: args.amountCents,
          // The receipt used to quote args.amountCents alone — the invoice
          // amount. With a surcharge the card was charged more than that, so
          // HoundStack's own receipt disagreed with the customer's statement
          // and nothing in the product could explain the gap.
          surchargeCents: args.surchargeCents ?? 0,
          // The tip, so the receipt adds up to what hit the card and thanks
          // the customer for it by name.
          tipCents,
          paidAt: new Date().toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
            year: "numeric",
          }),
        },
      });
    } catch (e) {
      console.error("receipt email failed", args.invoiceId, errorTag(e));
    }
  }
  return true;
}

export type ReconcileOutcome =
  | "marked_paid" // Stripe says paid; we flipped it just now
  | "already_paid" // nothing to do (or another writer claimed the flip first)
  | "not_paid_yet" // session/intent exists but hasn't been paid
  | "no_session" // invoice has no checkout session or payment intent
  | "skipped"; // void/missing invoice, no connected account, or Stripe unreachable

/** Check the invoice's checkout session — and, for the inline Payment Element
 *  flow, its payment intent — on the org's connected account, and mark the
 *  invoice paid if Stripe says it is. Never throws. */
export async function reconcileInvoicePayment(invoiceId: string): Promise<ReconcileOutcome> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: inv } = await supabaseAdmin
      .from("invoices")
      .select(
        "id, organization_id, status, total_cents, currency, stripe_checkout_session_id, stripe_payment_intent_id",
      )
      .eq("id", invoiceId)
      .maybeSingle();
    if (!inv) return "skipped";
    if (inv.status === "paid") return "already_paid";
    if (inv.status === "void") return "skipped";
    if (!inv.stripe_checkout_session_id && !inv.stripe_payment_intent_id) return "no_session";

    const { resolveOrgStripeAccount, connectStripe } = await import("@/lib/stripe-connect.server");
    const acct = await resolveOrgStripeAccount(inv.organization_id);
    if (!acct) return "skipped";
    const stripe = await connectStripe();
    const acctOpts = { stripeAccount: acct.accountId };

    // 1) Hosted Checkout path (staff link + portal "Pay now" redirect).
    if (inv.stripe_checkout_session_id) {
      try {
        const session = await stripe.checkout.sessions.retrieve(
          inv.stripe_checkout_session_id,
          undefined,
          acctOpts,
        );
        if (session.payment_status === "paid") {
          const pi =
            typeof session.payment_intent === "string"
              ? session.payment_intent
              : (session.payment_intent?.id ?? null);
          const ok = await markInvoicePaidFromStripe(supabaseAdmin, {
            invoiceId: inv.id,
            organizationId: inv.organization_id,
            amountCents: session.amount_total ?? inv.total_cents ?? 0,
            currency: session.currency ?? inv.currency ?? "usd",
            paymentIntentId: pi,
            checkoutSessionId: session.id,
            raw: {
              source: "reconcile",
              session_id: session.id,
              payment_status: session.payment_status,
            },
          });
          return ok ? "marked_paid" : "already_paid";
        }
      } catch (e) {
        console.error("reconcile: session retrieve failed", invoiceId, e);
      }
    }

    // 2) Inline Payment Element path (PI stored on the invoice, no session).
    // The metadata check ties the PI to this exact invoice so a stale or
    // foreign intent id on the row can never mark it paid.
    if (inv.stripe_payment_intent_id) {
      try {
        const pi = await stripe.paymentIntents.retrieve(
          inv.stripe_payment_intent_id,
          undefined,
          acctOpts,
        );
        if (pi.status === "succeeded" && pi.metadata?.invoice_id === inv.id) {
          // Same split as the webhook. This path is the FALLBACK for a missed
          // webhook and therefore runs against exactly the intents that carry a
          // surcharge — the saved-card and autopay charges store their intent id
          // on the invoice and the nightly run re-reconciles it. Passing
          // `pi.amount` raw credited base + surcharge against the invoice and
          // recorded surcharge_cents = 0, so a $100 invoice paid with an $0.80
          // ACH pass-through settled as $100.80 of revenue.
          //
          // The tip likewise: a tipped pay-link payment whose webhook was
          // missed lands HERE, and crediting `pi.amount` would pay the invoice
          // the tip and count it as revenue.
          const { invoiceAppliedCents, surchargeFromMetadata, tipAppliedCents } =
            await import("@/lib/processing-fee.server");
          const charged = pi.amount ?? inv.total_cents ?? 0;
          const ok = await markInvoicePaidFromStripe(supabaseAdmin, {
            invoiceId: inv.id,
            organizationId: inv.organization_id,
            amountCents: invoiceAppliedCents(charged, pi.metadata),
            surchargeCents: surchargeFromMetadata(pi.metadata),
            tipCents: tipAppliedCents(charged, pi.metadata),
            currency: pi.currency ?? inv.currency ?? "usd",
            paymentIntentId: pi.id,
            raw: { source: "reconcile", payment_intent_id: pi.id, pi_status: pi.status },
          });
          return ok ? "marked_paid" : "already_paid";
        }
      } catch (e) {
        console.error("reconcile: payment intent retrieve failed", invoiceId, e);
      }
    }

    return "not_paid_yet";
  } catch (e) {
    console.error("invoice reconcile failed", invoiceId, e);
    return "skipped";
  }
}

export type PiSyncOutcome =
  | "none" // no stored payment intent
  | "processing" // an in-flight bank debit — the invoice IS being paid
  | "synced" // confirmable intent updated to the current open amount
  | "canceled" // nothing due (or invoice no longer open) — intent canceled
  | "other"; // succeeded/canceled/etc. — reconcile handles those

/** Keep a stored, still-confirmable PaymentIntent in step with the invoice's
 *  CURRENT open amount. Credit application shrinks the open amount after an
 *  intent may already be sitting in a client's open pay page; without this the
 *  client confirms the stale gross amount AND the credit is consumed. Called
 *  after every credit application. Never throws. */
export async function syncInvoicePaymentIntentAmount(invoiceId: string): Promise<PiSyncOutcome> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: inv } = await supabaseAdmin
      .from("invoices")
      .select(
        "id, organization_id, status, total_cents, tax_cents, credit_applied_cents, amount_paid_cents, currency, stripe_payment_intent_id",
      )
      .eq("id", invoiceId)
      .maybeSingle();
    if (!inv?.stripe_payment_intent_id) return "none";

    const { resolveOrgStripeAccount, connectStripe } = await import("@/lib/stripe-connect.server");
    const acct = await resolveOrgStripeAccount(inv.organization_id);
    if (!acct) return "other";
    const stripe = await connectStripe();
    const acctOpts = { stripeAccount: acct.accountId };

    const pi = await stripe.paymentIntents.retrieve(
      inv.stripe_payment_intent_id,
      undefined,
      acctOpts,
    );
    if (pi.status === "processing") return "processing";
    const confirmable =
      pi.status === "requires_payment_method" ||
      pi.status === "requires_confirmation" ||
      pi.status === "requires_action";
    if (!confirmable) return "other";

    // Net of credit and of any partial payment: after a check for part of
    // the bill, the client's open pay page is shrunk to what is left.
    const { invoiceDueCents } = await import("@/lib/ar");
    const dueCents = invoiceDueCents(inv);
    if (inv.status !== "open" || dueCents <= 0) {
      await stripe.paymentIntents.cancel(pi.id, {}, acctOpts);
      return "canceled";
    }
    if (pi.amount !== dueCents || tipFromMetadata(pi.metadata) > 0) {
      await stripe.paymentIntents.update(
        pi.id,
        {
          amount: dueCents,
          // Must move with the amount — see the note at the other update
          // sites. This one is the sharpest: it exists precisely to shrink a
          // charge after credit is applied, so leaving the fee behind is
          // guaranteed here rather than incidental.
          // The Stripe costs passed through at create time (Radar, #825; a
          // tap's fee, #757) are per charge, not per dollar, so they are
          // kept as they were rather than recomputed or dropped.
          application_fee_amount: withPassThroughFees(
            platformFeeCents(dueCents, inv),
            passedThroughFeeCents(pi.metadata),
          ),
          // A tip chosen against the OLD amount is dropped with it: the
          // intent is reset to the invoice alone and the payer picks again.
          // Written explicitly because Stripe merges metadata, and a stale
          // tip_cents on an untipped amount would make the webhook
          // under-credit the invoice by the tip that is no longer there.
          metadata: tipMetadata(0),
        },
        acctOpts,
      );
    }
    return "synced";
  } catch (e) {
    console.error("invoice PI amount sync failed", invoiceId, e);
    return "other";
  }
}

/** True when the invoice's stored PaymentIntent is an in-flight bank debit.
 *  Money paths must not apply credit or charge on top of a processing debit —
 *  both would collect twice when it clears. Never throws (unknown → false,
 *  the atomic paid-claim remains the last line of defense). */
export async function invoiceHasProcessingIntent(invoiceId: string): Promise<boolean> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: inv } = await supabaseAdmin
      .from("invoices")
      .select("id, organization_id, stripe_payment_intent_id")
      .eq("id", invoiceId)
      .maybeSingle();
    if (!inv?.stripe_payment_intent_id) return false;
    const { resolveOrgStripeAccount, connectStripe } = await import("@/lib/stripe-connect.server");
    const acct = await resolveOrgStripeAccount(inv.organization_id);
    if (!acct) return false;
    const stripe = await connectStripe();
    const pi = await stripe.paymentIntents.retrieve(inv.stripe_payment_intent_id, undefined, {
      stripeAccount: acct.accountId,
    });
    return pi.status === "processing";
  } catch {
    return false;
  }
}

/** Sweep an org's open invoices that have a checkout session or payment
 *  intent attached. Returns how many were flipped to paid. */
export async function reconcileOpenInvoicesForOrg(orgId: string, limit = 25): Promise<number> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: rows } = await supabaseAdmin
    .from("invoices")
    .select("id")
    .eq("organization_id", orgId)
    .eq("status", "open")
    .or("stripe_checkout_session_id.not.is.null,stripe_payment_intent_id.not.is.null")
    .order("updated_at", { ascending: false })
    .limit(limit);
  let flipped = 0;
  for (const r of rows ?? []) {
    if ((await reconcileInvoicePayment(r.id)) === "marked_paid") flipped++;
  }
  return flipped;
}
