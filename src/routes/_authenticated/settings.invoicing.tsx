import { createFileRoute, Link } from "@tanstack/react-router";
import { SettingsLoadGate } from "@/components/settings/SettingsLoadGate";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, queryOptions } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { getAutomationSettings, updateAutomationSettings } from "@/lib/automation.functions";
import { NET_DAYS_MIN, NET_DAYS_MAX, GRACE_DAYS_MIN, GRACE_DAYS_MAX } from "@/lib/billing-settings";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { readableError } from "@/lib/readable-error";
import i18n from "@/lib/i18n";
import { getSalesTaxSettings, updateSalesTaxSettings } from "@/lib/sales-tax.functions";
import {
  DEFAULT_SALES_TAX_LABEL,
  formatTaxRate,
  invoiceTotals,
  parseTaxRatePercent,
  taxLineLabel,
} from "@/lib/sales-tax";
import { pageTitle } from "@/lib/page-title";
import { useUnsavedChangesGuard } from "@/hooks/useUnsavedChangesGuard";
import { SaveStatus, useSaveStatus } from "@/components/SaveStatus";
import { TextingNotLiveText } from "@/components/TextingNotLive";
import { useClientTexting } from "@/hooks/useClientTexting";
import { prefetchInvoicingPage } from "@/lib/settings-prefetch";

const key = ["automation"] as const;
const taxKey = ["sales-tax-settings"] as const;

// B9: the discoverable home for client-invoicing settings (net terms, grace
// period, auto-send, and since the Settings regroup the overdue reminders and
// the failed-payment steps, which used to sit on Automation). Lives in the Financial settings group next to the
// platform-subscription "Billing" page, which is HoundStack's OWN SaaS bill,
// not the tenant's client invoicing. Both this page and Settings > Automation
// read/write the same org columns through the one owning server fn
// (updateAutomationSettings), which patches only the fields each page sends.
export const Route = createFileRoute("/_authenticated/settings/invoicing")({
  head: () => ({ meta: [{ title: pageTitle("Invoicing", "Settings") }] }),
  // #1230: both reads start with the navigation, together, and nothing is
  // awaited. See lib/settings-prefetch.ts.
  loader: ({ context }) => {
    prefetchInvoicingPage(context.queryClient, context.organization?.role);
  },
  component: InvoicingPage,
});

// A failed load reads the Settings load error, not the app-wide error page
// with the server's own text (#1301).
function InvoicingPage() {
  const load = useServerFn(getAutomationSettings);
  const q = useQuery(queryOptions({ queryKey: key, queryFn: () => load() }));
  return (
    <SettingsLoadGate query={q} what="invoicing settings" fields={4}>
      {(data) => <InvoicingForm data={data} refetch={q.refetch} />}
    </SettingsLoadGate>
  );
}

type InvoicingData = Awaited<ReturnType<typeof getAutomationSettings>>;

function InvoicingForm({ data, refetch }: { data: InvoicingData; refetch: () => unknown }) {
  const save = useServerFn(updateAutomationSettings);
  // Until this business has its own texting number, the overdue reminder goes
  // by email only, and the line under it says so.
  const texting = useClientTexting();

  const [autoInv, setAutoInv] = useState<boolean>(data.auto_invoice_enabled);
  const [netDays, setNetDays] = useState<number>(data.invoice_net_days ?? 15);
  const [graceDays, setGraceDays] = useState<number>(data.invoice_grace_days ?? 3);
  const [remOn, setRemOn] = useState<boolean>(data.overdue_reminders_enabled);
  const [remDays, setRemDays] = useState<number>(data.overdue_reminder_days);
  const [ladder, setLadder] = useState<string>((data.dunning_retry_days ?? [1, 3, 7]).join(", "));
  const [pauseAfter, setPauseAfter] = useState<number>(data.dunning_pause_after_failures ?? 3);

  useEffect(() => {
    setAutoInv(data.auto_invoice_enabled);
    setNetDays(data.invoice_net_days ?? 15);
    setGraceDays(data.invoice_grace_days ?? 3);
    setRemOn(data.overdue_reminders_enabled);
    setRemDays(data.overdue_reminder_days);
    setLadder((data.dunning_retry_days ?? [1, 3, 7]).join(", "));
    setPauseAfter(data.dunning_pause_after_failures ?? 3);
  }, [data]);

  const dirty =
    autoInv !== data.auto_invoice_enabled ||
    netDays !== (data.invoice_net_days ?? 15) ||
    graceDays !== (data.invoice_grace_days ?? 3) ||
    remOn !== data.overdue_reminders_enabled ||
    remDays !== data.overdue_reminder_days ||
    ladder !== (data.dunning_retry_days ?? [1, 3, 7]).join(", ") ||
    pauseAfter !== (data.dunning_pause_after_failures ?? 3);
  // Sales tax saves on its own button, so it says for itself what is unsaved.
  const [taxDirty, setTaxDirty] = useState(false);
  const { dialog: leaveDialog } = useUnsavedChangesGuard(dirty || taxDirty);
  const { saved, markSaved } = useSaveStatus(dirty);

  const mut = useMutation({
    mutationFn: () => {
      const parsedLadder = ladder
        .split(/[,\s]+/)
        .map((s) => Number(s))
        .filter((n) => Number.isFinite(n) && n > 0 && n <= 60);
      if (parsedLadder.length === 0) throw new Error("Enter at least one retry day (e.g. 1, 3, 7)");
      return save({
        data: {
          autoInvoiceEnabled: autoInv,
          invoiceNetDays: netDays,
          invoiceGraceDays: graceDays,
          overdueRemindersEnabled: remOn,
          overdueReminderDays: remDays,
          dunningRetryDays: parsedLadder.slice(0, 6),
          dunningPauseAfterFailures: pauseAfter,
        },
      });
    },
    onSuccess: async () => {
      toast.success("Invoicing settings saved");
      await refetch();
      markSaved();
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold">Invoicing</h2>
        <p className="text-sm text-muted-foreground">
          How invoices to your clients are dated, held for review, and sent. This is separate from
          your own HoundStack subscription under{" "}
          <Link to="/settings/billing" className="text-primary underline">
            Settings &rsaquo; Billing
          </Link>
          .
        </p>
        <p className="mt-1 text-sm">
          <Link to="/settings/accounting" className="text-primary underline">
            Connect QuickBooks
          </Link>
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Payment terms</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="max-w-xs">
            <Label htmlFor="netdays">Net terms (days)</Label>
            <Input
              id="netdays"
              type="number"
              min={NET_DAYS_MIN}
              max={NET_DAYS_MAX}
              value={netDays}
              onChange={(e) => setNetDays(Number(e.target.value))}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            Invoices are due {netDays} day{netDays === 1 ? "" : "s"} after the day they're created
            (net {netDays}), not after they're sent, so the grace period counts toward those days.
            Some invoices set their own due date, such as pet-sitting stays, payments at online
            signup and imported balances. Open invoices past their due date show as overdue on the
            Invoices page and in the client portal.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Automatic invoicing</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={autoInv}
              onChange={(e) => setAutoInv(e.target.checked)}
            />
            Bill clients automatically on each client's cadence
          </label>
          <p className="text-xs text-muted-foreground">
            Invoice a visit when it is done, from the visit. When this is on, completed and billable
            skipped visits that are not on an invoice yet are billed at the end of each client's
            cycle. That invoice waits for the grace period below, then is emailed.
          </p>

          <div className="max-w-xs pt-1">
            <Label htmlFor="gracedays">Grace period (days)</Label>
            <Input
              id="gracedays"
              type="number"
              min={GRACE_DAYS_MIN}
              max={GRACE_DAYS_MAX}
              value={graceDays}
              onChange={(e) => setGraceDays(Number(e.target.value))}
              disabled={!autoInv}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            Auto-generated invoices wait {graceDays} day{graceDays === 1 ? "" : "s"} for review
            before they send, so you can edit or void them first. Set 0 to send the same day.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Overdue reminders</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <label className="flex items-center gap-2 text-sm touch:min-h-11">
            <input type="checkbox" checked={remOn} onChange={(e) => setRemOn(e.target.checked)} />
            Send a reminder when an open invoice is past due
          </label>
          <div className="max-w-xs">
            <Label htmlFor="remdays">Days past the due date before reminding</Label>
            <Input
              id="remdays"
              type="number"
              min={1}
              max={90}
              value={remDays}
              onChange={(e) => setRemDays(Number(e.target.value))}
              disabled={!remOn}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {texting ? (
              "By email, and by text to clients who have agreed to texts. "
            ) : (
              <>
                By email, to clients who have not opted out.{" "}
                <TextingNotLiveText tail="The text part of this reminder starts once texting is live." />{" "}
              </>
            )}
            Reminders re-send at most every {remDays} day{remDays === 1 ? "" : "s"}.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>When a card payment fails</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="max-w-md">
            <Label htmlFor="ladder">Retry the card this many days after the first failure</Label>
            <Input
              id="ladder"
              value={ladder}
              onChange={(e) => setLadder(e.target.value)}
              placeholder="1, 3, 7"
            />
            <p className="mt-1 text-xs text-muted-foreground">
              Separate days with commas. The default 1, 3, 7 retries the card 1 day, 3 days and 7
              days after the first failure.
            </p>
          </div>
          <div className="max-w-xs">
            <Label htmlFor="pauseAfter">Pause service after this many failures</Label>
            <Input
              id="pauseAfter"
              type="number"
              min={1}
              max={10}
              value={pauseAfter}
              onChange={(e) => setPauseAfter(Number(e.target.value))}
            />
            <p className="mt-1 text-xs text-muted-foreground">
              The client's subscription stays paused until they update their card. No new visits are
              scheduled while it is paused.
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Invoice sending lifecycle</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>
            <span className="font-medium text-foreground">Held (scheduled to send)</span>: a freshly
            auto-generated invoice waits out its grace period. Until its send date it reads{" "}
            <span className="font-medium text-foreground">Scheduled</span> instead of Open, and on
            the Invoices page and in the invoice drawer it also shows a{" "}
            <span className="font-medium text-foreground">Scheduled to send</span> chip with the
            day it will go out.
          </p>
          <p>
            <span className="font-medium text-foreground">Send now</span>: open a held invoice and
            use <span className="font-medium text-foreground">Send now</span> to email it right away
            instead of waiting. It is marked sent and will not be emailed again.
          </p>
          <p>
            <span className="font-medium text-foreground">Sent</span>: once emailed (automatically
            at the end of grace, or via Send now), the invoice shows a{" "}
            <span className="font-medium text-foreground">Sent</span> chip with the day it went
            out. Sending does
            not change the due date, which was set when the invoice was created.
          </p>
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => mut.mutate()} disabled={mut.isPending}>
          {mut.isPending ? "Saving…" : "Save invoicing settings"}
        </Button>
        <SaveStatus dirty={dirty} saved={saved} />
      </div>

      <SalesTaxCard onDirtyChange={setTaxDirty} />
      {leaveDialog}
    </div>
  );
}

/** "8.25" from 825, for the input box: no % sign, no trailing zeros. */
function percentText(bps: number): string {
  return formatTaxRate(bps).replace(/%$/, "");
}

// Its own card with its own Save: the rate is a separate decision from the
// payment terms above, and it moves every invoice made after it is saved.
function SalesTaxCard({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const load = useServerFn(getSalesTaxSettings);
  const q = useQuery(queryOptions({ queryKey: taxKey, queryFn: () => load() }));
  return (
    <SettingsLoadGate query={q} what="invoicing settings" fields={2}>
      {(data) => <SalesTaxForm data={data} refetch={q.refetch} onDirtyChange={onDirtyChange} />}
    </SettingsLoadGate>
  );
}

type SalesTaxData = Awaited<ReturnType<typeof getSalesTaxSettings>>;

function SalesTaxForm({
  data,
  refetch,
  onDirtyChange,
}: {
  data: SalesTaxData;
  refetch: () => unknown;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const save = useServerFn(updateSalesTaxSettings);
  const [rateText, setRateText] = useState<string>(percentText(data.rateBps));
  const [label, setLabel] = useState<string>(data.label);

  useEffect(() => {
    setRateText(percentText(data.rateBps));
    setLabel(data.label);
  }, [data]);

  const rateBps = parseTaxRatePercent(rateText);
  const example = rateBps !== null && rateBps > 0 ? invoiceTotals(10_000, rateBps, label) : null;
  // Compared as it would be saved, so "8.50" for 8.5 or a trailing space is no change.
  const dirty =
    rateBps !== data.rateBps || (label.trim() || DEFAULT_SALES_TAX_LABEL) !== data.label;
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  const { saved, markSaved } = useSaveStatus(dirty);

  const mut = useMutation({
    mutationFn: () => {
      if (rateBps === null) throw new Error("Enter a rate between 0 and 25, like 8.25.");
      return save({ data: { rateBps, label: label.trim() || DEFAULT_SALES_TAX_LABEL } });
    },
    onSuccess: async () => {
      toast.success("Sales tax saved");
      await refetch();
      markSaved();
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sales tax</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Most pet-waste services are not taxable, so this starts at 0% and most businesses leave it
          there. Some states do tax them. Ask your accountant whether you need to charge sales tax,
          and at what rate, before you set one.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="min-w-0">
            <Label htmlFor="taxrate">Tax rate (%)</Label>
            <Input
              id="taxrate"
              inputMode="decimal"
              autoComplete="off"
              value={rateText}
              onChange={(e) => setRateText(e.target.value)}
              aria-invalid={rateBps === null}
            />
          </div>
          <div className="min-w-0">
            <Label htmlFor="taxlabel">Name on the invoice</Label>
            <Input
              id="taxlabel"
              maxLength={40}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={DEFAULT_SALES_TAX_LABEL}
            />
          </div>
        </div>
        {rateBps === null ? (
          <p className="text-xs text-destructive">Enter a rate between 0 and 25, like 8.25.</p>
        ) : example ? (
          <p className="text-xs text-muted-foreground">
            A $100.00 invoice becomes ${(example.totalCents / 100).toFixed(2)}, with a line for{" "}
            {taxLineLabel(example.taxLabel, rateBps)} of ${(example.taxCents / 100).toFixed(2)}. Tax
            is charged on the whole invoice and rounded once to the nearest cent.
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            No sales tax is added to invoices, and no tax line is shown.
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          New invoices use the rate you save. Existing invoices keep their rate. Set tax exemptions
          in Edit client. Collected tax appears separately in Tax reports.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => mut.mutate()} disabled={mut.isPending || rateBps === null}>
            {mut.isPending ? "Saving…" : "Save sales tax"}
          </Button>
          <SaveStatus dirty={dirty} saved={saved} />
        </div>
      </CardContent>
    </Card>
  );
}
