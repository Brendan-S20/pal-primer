import { linkUrl } from "@/lib/app-origin";
import { invoiceDueCents, isPartiallyPaid } from "@/lib/ar";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { LoadError } from "@/components/LoadError";
import { useServerFn } from "@tanstack/react-start";
import { LineQuantity } from "@/components/LineQuantity";
import { useRef, useState } from "react";
import { bulkMarkInvoicesPaid, getInvoice, voidInvoice } from "@/lib/invoices.functions";
import { voidRefundedInvoice } from "@/lib/invoice-void.functions";
import { showsTaxLine, taxLineLabel } from "@/lib/sales-tax";
import { useRecordPaymentDialog, type RecordPaymentAnswer } from "@/components/RecordPaymentDialog";
import { describeManualPayment } from "@/lib/manual-payments";
import { StaffInvoicePayForm } from "@/components/StaffInvoicePayForm";
import { RefundPaymentAction } from "@/components/RefundPaymentAction";
import { ManualRefundAction } from "@/components/ManualRefundAction";
import { getMyOrg } from "@/lib/org.functions";
import { getQuickBooksStatus, syncInvoice } from "@/lib/accounting.functions";
import { hasPermission, permissionsOf } from "@/lib/permissions";
import { sendInvoiceEmail, getEmailSendStatus } from "@/lib/notifications.functions";
import { reportQueuedSend } from "@/lib/send-report";
import { describePaymentSplit, formatDay, formatDateTime, surchargeSplit } from "@/lib/format";
import { formatLineItemDescription, invoiceNumberLabel } from "@/lib/invoice-labels";
import { Button } from "@/components/ui/button";
import { StatusChip, SectionLabel } from "@/components/client-detail/primitives";
import { invoiceRefundState, invoiceStatusChip, voidAfterRefund } from "@/lib/refund-outcome";
import { cannotEmailInvoice, SCHEDULED_LABEL } from "@/lib/invoice-send-state";
import { InvoiceNoEmailNotice } from "@/components/InvoiceNoEmailNotice";
import { ConfirmButton } from "@/components/ConfirmButton";
import { DownloadPdfButton } from "@/components/DownloadPdfButton";
import { downloadInvoicePdf } from "@/lib/document-pdf.functions";
import { toast } from "sonner";
import { readableError } from "@/lib/readable-error";
import i18n from "@/lib/i18n";
import { pageTitle, titleHead, useDocumentTitle } from "@/lib/page-title";
import { DEFAULT_ORG_TIMEZONE, orgToday } from "@/lib/org-day";
import { isInvoiceOverdue } from "@/lib/overdue";
import { toastSaveError } from "@/lib/stale-write-toast";

export const Route = createFileRoute("/_authenticated/invoices/$invoiceId")({
  head: () => titleHead("Invoice"),
  component: InvoiceDetail,
});

function fmtCents(c: number, currency = "usd") {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format((c ?? 0) / 100);
}

// StatusChip tone mapping for invoice statuses that aren't in the shared
// palette. paid/open/void map directly; draft renders inert gray and
// uncollectible borrows the destructive "overdue" tone.
const CHIP_STATUS: Record<string, string> = { draft: "inactive", uncollectible: "overdue" };
const CHIP_LABEL: Record<string, string> = { draft: "Draft", uncollectible: "Uncollectible" };
function InvoiceChip({
  status,
  label,
  className,
}: {
  status: string;
  label?: string;
  className?: string;
}) {
  return (
    <StatusChip
      status={CHIP_STATUS[status] ?? status}
      label={label ?? CHIP_LABEL[status]}
      className={className}
    />
  );
}

// Print stylesheet for "Print": only the invoice document
// (.invoice-print-area — header, bill-to, line items, totals) prints. The
// toolbar, payment form, and payment history live outside the print area and
// are never included. On paper the card flattens to a plain white sheet.
const PRINT_STYLES = `
@media print {
  body * { visibility: hidden; }
  .invoice-print-area, .invoice-print-area * { visibility: visible; }
  .invoice-print-area {
    position: absolute; left: 0; top: 0; width: 100%;
    margin: 0; padding: 24px;
    background: white; color: black;
    border: none; border-radius: 0; box-shadow: none;
  }
  .invoice-print-area * { box-shadow: none !important; }
}
`;

function InvoiceDetail() {
  const { invoiceId } = Route.useParams();
  const get = useServerFn(getInvoice);
  const voidFn = useServerFn(voidInvoice);
  const voidRefundedFn = useServerFn(voidRefundedInvoice);
  const paidFn = useServerFn(bulkMarkInvoicesPaid);
  const orgFn = useServerFn(getMyOrg);
  const pdfFn = useServerFn(downloadInvoicePdf);
  const qc = useQueryClient();
  const { ask: askPayment, dialog: paymentDialog } = useRecordPaymentDialog();

  const q = useQuery({
    queryKey: ["invoice", invoiceId],
    queryFn: () => get({ data: { id: invoiceId } }),
  });
  const orgQ = useQuery({ queryKey: ["my-org"], queryFn: () => orgFn(), staleTime: 60_000 });
  // The QuickBooks button is drawn only for someone who can send (the office)
  // and only while QuickBooks is connected.
  const qboFn = useServerFn(getQuickBooksStatus);
  const qboQ = useQuery({
    queryKey: ["qbo-status"],
    queryFn: () => qboFn(),
    staleTime: 5 * 60_000,
    retry: false,
    // The configured set (#863), or the role's defaults before it arrives.
    enabled:
      permissionsOf(orgQ.data?.organization)?.includes("manage_settings") ??
      hasPermission((orgQ.data?.organization?.role as any) ?? null, "manage_settings"),
  });
  const qboConnected = qboQ.data?.connection?.status === "connected";
  // "INV-10420 · Invoices", from the same label the page's heading prints.
  const loadedInvoice = q.data?.invoice as { id: string; number?: number | null } | undefined;
  useDocumentTitle(loadedInvoice ? pageTitle(invoiceNumberLabel(loadedInvoice), "Invoices") : null);

  // In-app payment (B2/I8): the shared three-part payment panel — saved card
  // with exact instrument + amount, account credit, or new card entry via the
  // Payment Element. Same component the invoice drawer embeds.
  const [payOpen, setPayOpen] = useState(false);

  // `version` is the invoice as this page showed it when Record payment was
  // pressed. A payment or a void somebody else saved since makes the server
  // refuse this one and the page offer Reload (#655).
  const reloadInvoice = () => {
    qc.invalidateQueries({ queryKey: ["invoice", invoiceId] });
    qc.invalidateQueries({ queryKey: ["invoice-detail", invoiceId] });
    qc.invalidateQueries({ queryKey: ["invoices"] });
  };
  const recordM = useMutation({
    mutationFn: ({ how, version }: { how: RecordPaymentAnswer; version?: string | null }) =>
      paidFn({
        data: {
          ids: [invoiceId],
          ...how,
          ...(version !== undefined ? { expectedVersion: version } : {}),
        },
      }),
    onSuccess: (r) => {
      if (!r.ok) {
        toast.error(
          r.refusal ??
            "The payment could not be recorded. The invoice may already be paid or void.",
        );
      } else {
        toast.success(
          r.partial?.length
            ? "Partial payment recorded. The rest stays open on the invoice"
            : "Payment recorded. Invoice paid",
        );
        setPayOpen(false);
      }
      if (r.tipFailed) toast.error("The payment was recorded, but the tip was not saved.");
      if (r.intentStillLive?.length) {
        toast.warning(
          "The payment link for this invoice is still live. Cancel it in Stripe, or the client can still be charged.",
          { duration: 15000 },
        );
      }
      qc.invalidateQueries({ queryKey: ["invoice", invoiceId] });
      qc.invalidateQueries({ queryKey: ["invoice-detail", invoiceId] });
      qc.invalidateQueries({ queryKey: ["invoices"] });
    },
    onError: (e: Error) => toastSaveError(e, reloadInvoice),
  });

  // The version when the Void confirm opened, not when it was confirmed: a
  // refetch while the dialog is up must not make a stale void look fresh.
  const voidFrom = useRef<string | null | undefined>(undefined);
  const voidM = useMutation({
    mutationFn: async () =>
      voidFn({
        data: {
          id: invoiceId,
          ...(voidFrom.current !== undefined ? { expectedVersion: voidFrom.current } : {}),
        },
      }),
    onSuccess: () => {
      toast.success("Invoice voided");
      qc.invalidateQueries({ queryKey: ["invoice", invoiceId] });
    },
    onError: (e: Error) => toastSaveError(e, reloadInvoice),
  });
  // Void after a full refund (#674): the record changes, no money moves. A
  // different server function from the one above, which cancels the pay
  // page's PaymentIntent on Stripe; this one makes no Stripe call at all.
  const voidRefundedM = useMutation({
    mutationFn: async () =>
      voidRefundedFn({
        data: {
          id: invoiceId,
          ...(voidFrom.current !== undefined ? { expectedVersion: voidFrom.current } : {}),
        },
      }),
    onSuccess: () => {
      toast.success("Invoice voided. No money moved.");
      qc.invalidateQueries({ queryKey: ["invoice", invoiceId] });
      qc.invalidateQueries({ queryKey: ["invoices"] });
    },
    onError: (e: Error) => toastSaveError(e, reloadInvoice),
  });

  const emailFn = useServerFn(sendInvoiceEmail);
  const statusFn = useServerFn(getEmailSendStatus);
  const emailM = useMutation({
    mutationFn: async () => emailFn({ data: { invoiceId } }),
    // "Sent" only once the provider has taken it; "not sent, copy link"
    // when it could not be queued at all (findings #32, #612).
    onSuccess: (r) =>
      reportQueuedSend(r, {
        what: "Invoice",
        poll: statusFn,
        onSent: () => qc.invalidateQueries({ queryKey: ["invoice", invoiceId] }),
      }),
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  const syncFn = useServerFn(syncInvoice);
  const syncM = useMutation({
    mutationFn: async () => syncFn({ data: { invoice_id: invoiceId } }),
    onSuccess: (r) => {
      toast.success(
        `Sent to QuickBooks (invoice #${r.remote_id}${r.payments ? `, ${r.payments} payment${r.payments === 1 ? "" : "s"}` : ""})`,
      );
      for (const e of r.payment_errors) toast.error(e);
      qc.invalidateQueries({ queryKey: ["invoice", invoiceId] });
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  if (q.isLoading) return <p className="text-muted-foreground">Loading…</p>;
  if (q.isError && !q.data)
    return <LoadError what="this invoice" onRetry={() => q.refetch()} retrying={q.isFetching} />;
  if (!q.data) return <p>Not found.</p>;
  const { invoice, items, payments } = q.data;
  const client = Array.isArray(invoice.clients) ? invoice.clients[0] : invoice.clients;
  const orgName = orgQ.data?.organization?.name;

  const shortId = invoiceNumberLabel(invoice as { id: string; number?: number | null });
  const subtotalCents = (invoice as any).subtotal_cents as number | null | undefined;
  const dueOn = (invoice as any).due_on as string | null | undefined;
  // The business's today, not the device's UTC day: "Overdue since" read a day
  // early every evening west of Greenwich, while the list and dashboard
  // (useOrgToday) did not (#654, R2-40).
  const tz =
    (orgQ.data?.organization as { timezone?: string | null } | undefined)?.timezone ||
    DEFAULT_ORG_TIMEZONE;
  const overdue = isInvoiceOverdue(invoice.status, dueOn, orgToday(tz));
  const today = orgToday(tz);
  // With no address the invoice is not scheduled to reach anyone (#1065).
  const noEmail = cannotEmailInvoice(invoice, client ? (client.primary_email ?? null) : undefined);
  // Void on a paid invoice is offered only once all of its money went back
  // (#674); partly refunded, the page says to refund the rest first.
  const refundVoid = voidAfterRefund(invoice);
  const voidedAt = (invoice as { voided_at?: string | null }).voided_at ?? null;
  const period =
    invoice.period_start && invoice.period_end && invoice.period_start !== invoice.period_end
      ? `${formatDay(invoice.period_start)} to ${formatDay(invoice.period_end)}`
      : invoice.period_end
        ? formatDay(invoice.period_end)
        : null;

  return (
    <>
      <style>{PRINT_STYLES}</style>
      {paymentDialog}
      <Link to="/invoices" className="text-sm text-muted-foreground hover:underline">
        ← Invoices
      </Link>

      {/* The invoice document: the only thing that prints. */}
      <div className="invoice-print-area rounded-xl border bg-card p-(--card-pad) shadow-sm sm:p-8">
        {/* Document header: issuer left, invoice meta right */}
        <div className="flex flex-col gap-6 sm:flex-row sm:items-start sm:justify-between">
          <div>
            {orgName && <p className="text-lg font-semibold">{orgName}</p>}
            <h1 className="mt-1 text-3xl font-semibold tracking-tight">Invoice</h1>
            <p className="mt-0.5 font-mono text-sm text-muted-foreground">{shortId}</p>
          </div>
          <div className="flex flex-col items-start gap-2 text-sm sm:items-end">
            {(() => {
              // Refunded money reads as refunded, not Paid (#674).
              const chip = invoiceStatusChip(invoice, noEmail ? undefined : today);
              if (chip.label === SCHEDULED_LABEL) {
                // The page is also the printed document, and the paper copy
                // is the bill as the client would read it: it says what it
                // always said (Open, with its due date). "Scheduled" is the
                // office's own note about the send queue, so it is on screen
                // only (#1042).
                return (
                  <>
                    <StatusChip status={chip.status} label={chip.label} className="print:hidden" />
                    <InvoiceChip status={invoice.status} className="hidden print:inline-flex" />
                  </>
                );
              }
              return chip.label ? (
                <StatusChip status={chip.status} label={chip.label} />
              ) : (
                <InvoiceChip status={invoice.status} />
              );
            })()}
            <div className="space-y-0.5 sm:text-right">
              {invoice.issued_at && (
                <p>
                  <span className="text-muted-foreground">Issued</span>{" "}
                  {formatDay(String(invoice.issued_at), undefined, tz)}
                </p>
              )}
              {dueOn && invoice.status !== "paid" && invoice.status !== "void" && (
                <p className={overdue ? "font-medium text-destructive" : ""}>
                  <span className={overdue ? "" : "text-muted-foreground"}>
                    {overdue ? "Overdue since" : "Due"}
                  </span>{" "}
                  {formatDay(dueOn)}
                </p>
              )}
              {period && (
                <p>
                  <span className="text-muted-foreground">Period</span> {period}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Billed to */}
        <div className="mt-8">
          <SectionLabel>Billed to</SectionLabel>
          <p className="mt-1.5 text-sm font-medium">{client?.display_name ?? "Client"}</p>
          {/* break-all: an address has no spaces, so a long one set the
              width of the page. Measured when this page first entered the
              width sweep: a 66-character address made the page 508px wide on
              a 360px phone. */}
          <p className="break-all text-sm text-muted-foreground">
            {client?.primary_email ?? "No email on file"}
          </p>
        </div>

        {/* Line items */}
        <div className="mt-8">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                <th className="pb-2 pr-4 font-semibold">Description</th>
                <th className="pb-2 text-right font-semibold">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={2} className="py-6 text-center text-muted-foreground">
                    No line items on this invoice.
                  </td>
                </tr>
              ) : (
                items.map((it) => (
                  <tr key={it.id}>
                    <td className="py-2.5 pr-4">
                      {formatLineItemDescription(it.description)}
                      <LineQuantity line={it} currency={invoice.currency} />
                    </td>
                    <td className="py-2.5 text-right tabular-nums">
                      {fmtCents(it.amount_cents, invoice.currency)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>

          {/* Totals, bottom-right */}
          <div className="mt-4 flex justify-end border-t pt-4">
            <div className="w-full max-w-xs space-y-2">
              {subtotalCents != null && (
                <div className="flex items-center justify-between text-sm text-muted-foreground">
                  <span>Subtotal</span>
                  <span className="tabular-nums">{fmtCents(subtotalCents, invoice.currency)}</span>
                </div>
              )}
              {/* Sales tax, its own line and only when there is some. */}
              {showsTaxLine(invoice) && (
                <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
                  <span className="min-w-0">
                    {taxLineLabel(invoice.tax_label, invoice.tax_rate_bps)}
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {fmtCents(invoice.tax_cents, invoice.currency)}
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2 text-sm font-medium">
                  Total
                  {invoice.status === "paid" && !invoiceRefundState(invoice) && (
                    <InvoiceChip status="paid" label="PAID" />
                  )}
                </span>
                <span className="text-xl font-semibold tabular-nums">
                  {fmtCents(invoice.total_cents, invoice.currency)}
                </span>
              </div>
              {/* Credit applications live on the invoice (credit_applied_cents
                  + the credit ledger), not in the payments cash list. Paid is
                  the sum of this invoice's payments; a partly paid invoice
                  stays open for the balance. */}
              {(invoice.credit_applied_cents ?? 0) > 0 && (
                <div className="flex items-center justify-between text-sm text-muted-foreground">
                  <span>Credit applied</span>
                  <span className="tabular-nums">
                    -{fmtCents(invoice.credit_applied_cents ?? 0, invoice.currency)}
                  </span>
                </div>
              )}
              {(invoice.amount_paid_cents ?? 0) > 0 && (
                <div className="flex items-center justify-between text-sm text-muted-foreground">
                  <span>Paid</span>
                  <span className="tabular-nums">
                    -{fmtCents(invoice.amount_paid_cents ?? 0, invoice.currency)}
                  </span>
                </div>
              )}
              {(invoice.amount_refunded_cents ?? 0) > 0 && (
                <div className="flex items-center justify-between text-sm text-muted-foreground">
                  <span>Refunded</span>
                  <span className="tabular-nums">
                    {fmtCents(invoice.amount_refunded_cents ?? 0, invoice.currency)}
                  </span>
                </div>
              )}
              {invoice.status === "open" &&
                ((invoice.credit_applied_cents ?? 0) > 0 ||
                  (invoice.amount_paid_cents ?? 0) > 0) && (
                  <div className="flex items-center justify-between text-sm font-medium">
                    <span>
                      {isPartiallyPaid(invoice) ? "Balance due (partially paid)" : "Balance due"}
                    </span>
                    <span className="tabular-nums">
                      {fmtCents(invoiceDueCents(invoice), invoice.currency)}
                    </span>
                  </div>
                )}
              {/* paid_at stays on a void after a full refund (#674), so the
                  invoice reads paid, then refunded, then voided. */}
              {invoice.paid_at && (invoice.status === "paid" || invoice.status === "void") && (
                <p className="text-right text-xs text-muted-foreground">
                  Paid {formatDay(String(invoice.paid_at), undefined, tz)}
                </p>
              )}
              {invoice.status === "void" && (
                <p className="text-right text-xs text-muted-foreground">
                  {voidedAt ? `Voided ${formatDay(String(voidedAt), undefined, tz)}. ` : ""}
                  This invoice was voided and is no longer payable.
                </p>
              )}
            </div>
          </div>
        </div>
      </div>

      {noEmail && (
        <InvoiceNoEmailNotice
          clientId={invoice.client_id}
          hasPayLink={!!invoice.public_token}
          className="print:hidden"
        />
      )}

      {/* Actions toolbar (never prints) */}
      <div className="flex flex-wrap items-center gap-2">
        {invoice.status !== "paid" && invoice.status !== "void" && (
          <>
            <Button onClick={() => setPayOpen((v) => !v)}>
              {payOpen ? "Hide payment form" : "Take payment"}
            </Button>
            <Button
              variant="outline"
              disabled={recordM.isPending}
              onClick={async () => {
                const due = invoiceDueCents(invoice);
                const version = q.data?.version;
                const how = await askPayment({
                  amountLine: `${fmtCents(due, invoice.currency)} is still owed${client?.display_name ? ` by ${client.display_name}` : ""}. The invoice is marked paid when the balance reaches zero. A payment can't be undone here.`,
                  balanceCents: due,
                });
                if (how) recordM.mutate({ how, version });
              }}
            >
              Record payment
            </Button>
            {client?.primary_email && (
              <Button variant="outline" onClick={() => emailM.mutate()} disabled={emailM.isPending}>
                {emailM.isPending ? "Sending…" : "Email invoice to client"}
              </Button>
            )}
            {(invoice as any).public_token && (
              <Button
                variant="outline"
                onClick={() => {
                  // linkUrl(): staff copy this and send it to a customer. From
                  // the binary the page origin is `capacitor://localhost`.
                  const url = linkUrl(`/pay/i/${(invoice as any).public_token}`);
                  navigator.clipboard.writeText(url).then(
                    () => toast.success("Pay link copied to clipboard"),
                    () => toast.error("Copy failed"),
                  );
                }}
              >
                Copy pay link
              </Button>
            )}
          </>
        )}
        {/* Repeatable: a second send updates the QuickBooks invoice and adds
            any payment recorded since, rather than creating anything twice. */}
        {invoice.status === "paid" && qboConnected && (
          <Button variant="outline" onClick={() => syncM.mutate()} disabled={syncM.isPending}>
            {syncM.isPending
              ? "Sending…"
              : (invoice as any).accounting_remote_id
                ? "Update in QuickBooks"
                : "Send to QuickBooks"}
          </Button>
        )}
        {/* A real PDF, made on the server: what a bookkeeper files. "Print"
            stays for the paper copy, and used to be the only way to get
            either (it was labelled "Download / print"). */}
        <DownloadPdfButton load={() => pdfFn({ data: { invoiceId } })} />
        <Button variant="outline" onClick={() => window.print()}>
          Print
        </Button>
        {invoice.status !== "paid" && invoice.status !== "void" && (
          <ConfirmButton
            title="Void this invoice?"
            description="Voiding removes this invoice from the client's balance and can't be undone."
            confirmLabel="Void invoice"
            onOpen={() => {
              voidFrom.current = q.data?.version;
            }}
            onConfirm={() => voidM.mutate()}
            disabled={voidM.isPending}
          >
            Void
          </ConfirmButton>
        )}
        {invoice.status === "paid" && refundVoid.offered && (
          <ConfirmButton
            title="Void this refunded invoice?"
            description="All of the payment already went back to the client. Voiding changes only the record: nothing is refunded, reversed or charged, the invoice keeps its paid and refunded amounts, and the visit can be invoiced again. This can't be undone."
            confirmLabel="Void invoice"
            onOpen={() => {
              voidFrom.current = q.data?.version;
            }}
            onConfirm={() => voidRefundedM.mutate()}
            disabled={voidRefundedM.isPending}
          >
            Void
          </ConfirmButton>
        )}
        {invoice.status === "paid" && !refundVoid.offered && refundVoid.reason && (
          <p className="self-center text-xs text-muted-foreground">{refundVoid.reason}</p>
        )}
        {(invoice as any).accounting_remote_id && (
          <span className="self-center text-xs text-muted-foreground">
            In QuickBooks · #{(invoice as any).accounting_remote_id}
          </span>
        )}
      </div>

      {/* Integrated payment card: the shared saved-card / credit / new-card
          panel (one implementation with the invoice drawer, I3). */}
      {payOpen && invoice.status !== "paid" && (
        <section className="rounded-xl border bg-card p-(--card-pad) shadow-sm">
          <SectionLabel>Take payment</SectionLabel>
          <p className="mt-1 font-mono text-xs text-muted-foreground">Invoice {shortId}</p>
          <div className="mt-4 max-w-lg">
            <StaffInvoicePayForm
              invoiceId={invoiceId}
              onPaid={() => {
                setPayOpen(false);
                qc.invalidateQueries({ queryKey: ["invoice", invoiceId] });
              }}
            />
          </div>
        </section>
      )}

      {/* Payment history (never prints) */}
      {payments.length > 0 && (
        <div>
          <SectionLabel className="mb-2">Payments</SectionLabel>
          <div className="relative overflow-x-auto rounded-xl border bg-card shadow-sm">
            <table className="w-full text-sm min-w-[560px]">
              <thead className="border-b bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-4 py-2 font-semibold">When</th>
                  <th className="px-4 py-2 font-semibold">Amount</th>
                  <th className="px-4 py-2 font-semibold">Status</th>
                  <th className="px-4 py-2 font-semibold">How</th>
                  <th className="px-4 py-2 font-semibold">Payment reference</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {payments.map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-2">
                      {formatDateTime(p.paid_at ?? p.created_at, tz) || (p.paid_at ?? p.created_at)}
                    </td>
                    <td className="px-4 py-2 align-top tabular-nums">
                      {/* What the card was charged — base + any surcharge,
                          as the invoice drawer shows it — because that is
                          the figure a refund is measured against. Showing
                          the base alone beside "$103.00 refunded" would read
                          as a refund larger than the payment. */}
                      {(() => {
                        const split = surchargeSplit(
                          p.amount_cents,
                          p.surcharge_cents,
                          p.tip_cents,
                        );
                        return (
                          <>
                            {fmtCents(split?.chargedCents ?? p.amount_cents, invoice.currency)}
                            {split && (
                              <span className="block text-xs text-muted-foreground">
                                {describePaymentSplit(split, (c) => fmtCents(c, invoice.currency))}
                              </span>
                            )}
                            {(p.tip_cents ?? 0) > 0 && (
                              <span className="block text-xs text-muted-foreground">
                                {p.tip_staff_name
                                  ? `Tip credited to ${p.tip_staff_name}`
                                  : "Tip not credited to a technician"}
                              </span>
                            )}
                          </>
                        );
                      })()}
                      {p.refunded_cents > 0 && (
                        <span className="block text-xs text-muted-foreground">
                          {fmtCents(p.refunded_cents, invoice.currency)} refunded
                        </span>
                      )}
                      {/* In THIS column rather than a trailing one: the table
                          scrolls sideways below 560px, and a control in the
                          last column is off the edge of a phone. */}
                      <div className="mt-1">
                        <RefundPaymentAction
                          payment={p}
                          invoiceId={invoiceId}
                          currency={invoice.currency}
                          customerName={client?.display_name}
                        />
                        <ManualRefundAction
                          payment={p}
                          invoiceId={invoiceId}
                          currency={invoice.currency}
                          customerName={client?.display_name}
                        />
                      </div>
                    </td>
                    <td className="px-4 py-2">
                      <StatusChip status={p.status} />
                    </td>
                    <td className="px-4 py-2">
                      {describeManualPayment(p.method, p.reference) ??
                        (p.stripe_payment_intent_id ? "Stripe" : "Not recorded")}
                    </td>
                    <td className="px-4 py-2 font-mono text-xs">
                      {p.stripe_payment_intent_id ?? p.reference ?? "-"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}

// The inline Payment Element form moved to the shared StaffInvoicePayForm
// component (src/components/StaffInvoicePayForm.tsx) so the invoice drawer
// and this page share one payment implementation.
