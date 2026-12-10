import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { KpiValueBone, ListSkeleton } from "@/components/PageSkeletons";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadError } from "@/components/LoadError";
import { PullToRefresh } from "@/components/motion/PullToRefresh";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useDeferredValue, useMemo, useRef, useState, type ReactNode } from "react";
import {
  listInvoices,
  getCollectedThisMonth,
  generateInvoicesForOrg,
  createManualInvoice,
  listUninvoicedWork,
  bulkVoidInvoices,
  bulkMarkInvoicesPaid,
  voidInvoice,
} from "@/lib/invoices.functions";
import { getEmailSendStatus, sendInvoiceEmail } from "@/lib/notifications.functions";
import { reportQueuedSend, type QueuedSendResult } from "@/lib/send-report";
import { formatDay } from "@/lib/format";
import { sendNowDescription } from "@/lib/invoice-send-state";
import { ClientSearchPicker, type PickedClient } from "@/components/ClientSearchPicker";
import { getMyOrg } from "@/lib/org.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  ChevronDown,
  Download,
  FileText,
  MoreHorizontal,
  Plus,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { readableError } from "@/lib/readable-error";
import i18n from "@/lib/i18n";
import { downloadCsv } from "@/lib/csv";
import { draftInvoiceItems, lineTotalCents, parseQuantity } from "@/lib/invoice-lines";
import { HelpTip } from "@/components/HelpTip";
import { useConfirmDialog } from "@/components/ConfirmDialog";
import { useRecordPaymentDialog, type RecordPaymentAnswer } from "@/components/RecordPaymentDialog";
import { FieldCollectionsCard } from "@/components/FieldCollectionsCard";
import { EmptyState, SectionLabel } from "@/components/client-detail/primitives";
import { InvoiceDrawer } from "@/components/InvoiceDrawer";
import { InvoiceCard, InvoiceRow } from "@/components/InvoiceRow";
import type { RowAction } from "@/components/RowActions";
import { invoiceDueCents, invoiceOutstandingCents } from "@/lib/ar";
import { toastSaveError } from "@/lib/stale-write-toast";
import { formatLineItemDescription, invoiceNumberLabel } from "@/lib/invoice-labels";
import type { VisitInvoiceLine } from "@/lib/visit-invoicing";
import { useRowSelection } from "@/hooks/useRowSelection";
import { cn } from "@/lib/utils";
import { titleHead } from "@/lib/page-title";
import { byWhatNeedsDoing } from "@/lib/invoice-order";
import { useOrgToday } from "@/hooks/useOrgToday";
import { useMotionList } from "@/lib/motion/use-motion-list";

export const Route = createFileRoute("/_authenticated/invoices/")({
  head: () => titleHead("Invoices"),
  // `?new` opens the manual-invoice dialog on arrival, so the phone's ➕ sheet
  // can offer "New invoice" as something that CREATES rather than as one more
  // row that lands you on a list and leaves you to find the button. See the
  // header of src/components/CreateSheet.tsx for why that distinction is
  // enforced rather than left to taste.
  validateSearch: (search: Record<string, unknown>): { new?: boolean } => ({
    new: search.new === true || search.new === "true" || search.new === "1" ? true : undefined,
  }),
  component: InvoicesPage,
});

function fmtCents(c: number, currency = "usd") {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format((c ?? 0) / 100);
}

const STATUSES = ["draft", "open", "paid", "void", "uncollectible"] as const;

/** A date filter that stays inside its wrapper on iOS WebKit, whose
 *  `type="date"` control otherwise keeps an intrinsic width wider than the
 *  box it is in (native-r2-10). */
const DATE_FILTER_INPUT = "min-w-0 appearance-none";
type StatusKey = (typeof STATUSES)[number] | "all";

function statusLabel(s: StatusKey) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

type DraftLine = {
  description: string;
  quantity: string;
  price: string;
  /** Set on a line that came from "Work not yet invoiced" (#605). */
  visitId?: string;
  addonChargeId?: string;
};

/** A linked line as the form edits it. */
function draftFrom(
  l: VisitInvoiceLine,
  visitId: string | undefined,
): DraftLine & { from?: string } {
  return {
    // Stored with its ISO date, as the billing run stores it; every surface
    // humanizes it when it renders.
    description: l.description,
    quantity: "1",
    price: (l.amountCents / 100).toFixed(2),
    visitId: l.visitId,
    addonChargeId: l.addonChargeId,
    // Which ticked row this line belongs to, so unticking removes it.
    from: visitId ?? l.addonChargeId,
  };
}

/** P3.1 quick charge: bill a client right now. When the invoice is for work
 *  already done, the office ticks the visits it covers, and each line then
 *  names its visit so the billing run does not bill it again (#605). */
function NewInvoiceDialog() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const createFn = useServerFn(createManualInvoice);
  const workFn = useServerFn(listUninvoicedWork);
  const emailFn = useServerFn(sendInvoiceEmail);
  const statusFn = useServerFn(getEmailSendStatus);
  const openedFromLink = Route.useSearch().new === true;
  const [open, setOpen] = useState(openedFromLink);
  const [clientId, setClientId] = useState("");
  // A line is a description, how many, and the price of one. Quantity starts
  // at 1, and a line of one is sent as only a total, exactly as before.
  const blankLine: DraftLine & { from?: string } = { description: "", quantity: "1", price: "" };
  const [items, setItems] = useState<Array<DraftLine & { from?: string }>>([blankLine]);
  // Emailed as it is created, by default. A manual invoice has no send_after,
  // so the nightly auto-send never picks it up: before this, "Create invoice"
  // left it Open, unsent, and waiting for somebody to find the Send button on
  // a page they had just been navigated away from.
  const [sendNow, setSendNow] = useState(true);
  // One key per invoice this dialog is making, sent with every attempt. The
  // server returns the invoice this key already made, so a double click, or a
  // retry after a response that never arrived (including closing the dialog
  // mid-save and opening it again), makes one invoice and one email (#607).
  // A new key once an invoice is made, and when the client changes.
  const [creationKey, setCreationKey] = useState(() => crypto.randomUUID());

  // The client picked in the search picker. It searches on the server
  // (#617): a <select> of the whole roster was empty past ~1,000 clients.
  const [picked, setPicked] = useState<PickedClient | null>(null);
  const workQ = useQuery({
    queryKey: ["uninvoiced-work", clientId],
    queryFn: () => workFn({ data: { clientId } }),
    enabled: open && !!clientId,
  });
  const work = workQ.data;
  const ticked = new Set(items.flatMap((i) => (i.from ? [i.from] : [])));
  const toggleWork = (key: string, lines: VisitInvoiceLine[], visitId?: string) => {
    if (ticked.has(key)) {
      const rest = items.filter((i) => i.from !== key);
      setItems(rest.length ? rest : [blankLine]);
      return;
    }
    // Replace the empty starter line rather than leave it above the work.
    const kept = items.filter((i) => i.from || i.description.trim() || i.price.trim());
    setItems([...kept, ...lines.map((l) => draftFrom(l, visitId))]);
  };
  const pickClient = (client: PickedClient | null) => {
    const id = client?.id ?? "";
    if (id !== clientId) setCreationKey(crypto.randomUUID());
    setPicked(client);
    setClientId(id);
    // Lines linked to another client's work cannot go on this invoice.
    const rest = items.filter((i) => !i.from);
    setItems(rest.length ? rest : [blankLine]);
  };
  const pickedEmail = picked?.primary_email?.trim() || null;
  const willEmail = sendNow && !!pickedEmail;

  // Per line, for the "= $45.00" beside an itemized line.
  const lines = items.map((i) => {
    const quantity = parseQuantity(i.quantity);
    const unitCents = Math.round((parseFloat(i.price) || 0) * 100);
    return { quantity, amountCents: quantity === null ? 0 : lineTotalCents(quantity, unitCents) };
  });
  // A quantity that is not one ("0", "1.255", "") blocks the button rather than
  // being quietly read as 1, which would bill something the form does not show.
  // A minus price is a discount line, and it is sent (#653): it used to be
  // filtered out here, so $20 - $5 was created as $20.
  const {
    items: parsedItems,
    badQuantity,
    problem: linesProblem,
    totalCents,
  } = draftInvoiceItems(items);

  const submitting = useRef(false);
  const createM = useMutation({
    mutationFn: async () => {
      const r = await createFn({ data: { clientId, items: parsedItems, creationKey } });
      if (!willEmail) return { ...r, emailed: null as null | QueuedSendResult };
      // The invoice exists either way; a failed email must not read as a
      // failed invoice, or the retry creates a second one. firstSend: only if
      // this invoice has never been emailed, so a retry does not send twice.
      try {
        const sent = await emailFn({ data: { invoiceId: r.invoiceId, firstSend: true } });
        return { ...r, emailed: sent as QueuedSendResult };
      } catch {
        return { ...r, emailed: { ok: false, recipient: pickedEmail } as QueuedSendResult };
      }
    },
    onSuccess: (r) => {
      toast.success(`Invoice created: ${fmtCents(r.totalCents)}`);
      // "Sent" once the provider has taken it, "not sent, copy link" if it
      // could not go (#612). Not "created and emailed" on queueing.
      if (r.emailed) {
        void reportQueuedSend(r.emailed, {
          what: "Invoice",
          poll: statusFn,
          onSent: () => qc.invalidateQueries({ queryKey: ["invoices"] }),
        });
      }
      qc.invalidateQueries({ queryKey: ["invoices"] });
      qc.invalidateQueries({ queryKey: ["uninvoiced-work"] });
      qc.invalidateQueries({ queryKey: ["visit-invoicing"] });
      setOpen(false);
      setClientId("");
      setPicked(null);
      setItems([blankLine]);
      setCreationKey(crypto.randomUUID());
      navigate({ to: "/invoices/$invoiceId", params: { invoiceId: r.invoiceId } });
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
    onSettled: () => {
      submitting.current = false;
    },
  });

  // Drop `?new` as soon as the dialog is dismissed. Left in place, a reload or
  // a Back into this entry would reopen a dialog the person just closed.
  const setDialogOpen = (next: boolean) => {
    setOpen(next);
    if (!next && openedFromLink) {
      void navigate({ to: "/invoices", search: {}, replace: true });
    }
  };

  return (
    <Dialog open={open} onOpenChange={setDialogOpen}>
      <DialogTrigger asChild>
        <Button>
          <Plus className="mr-1 h-4 w-4 shrink-0" /> New invoice
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New invoice</DialogTitle>
          <DialogDescription>
            Bill a client now. If it is for visits already done, tick them below so they are not
            billed again at the end of the client's cycle. The invoice opens immediately and is
            payable from their portal or the link in the email.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <label
              htmlFor="new-invoice-client"
              className="text-xs font-medium text-muted-foreground"
            >
              Client
            </label>
            <ClientSearchPicker
              id="new-invoice-client"
              value={picked}
              onChange={pickClient}
              enabled={open}
            />
          </div>
          {clientId && (
            <UninvoicedWorkList
              loading={workQ.isLoading}
              failed={workQ.isError}
              onRetry={() => workQ.refetch()}
              work={work}
              ticked={ticked}
              onToggle={toggleWork}
            />
          )}
          <div className="space-y-2">
            <label className="text-xs font-medium text-muted-foreground">Line items</label>
            {items.map((item, i) => {
              const set = (patch: Partial<typeof item>) =>
                setItems(items.map((it, j) => (j === i ? { ...it, ...patch } : it)));
              const line = lines[i];
              return (
                // Description on its own row below `sm`: three inputs and a
                // remove button across 320px leave the description about
                // forty pixels, which is where the words go.
                <div key={i} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                  <Input
                    aria-label={`Line ${i + 1} description`}
                    placeholder="Description (e.g. Extra dog)"
                    className="min-w-0 basis-full sm:basis-auto sm:flex-1"
                    value={item.description}
                    onChange={(e) => set({ description: e.target.value })}
                  />
                  <Input
                    aria-label={`Line ${i + 1} quantity`}
                    inputMode="decimal"
                    className="w-16 shrink-0"
                    value={item.quantity}
                    aria-invalid={item.description.trim() !== "" && line.quantity === null}
                    onChange={(e) => set({ quantity: e.target.value })}
                  />
                  <span className="shrink-0 text-sm text-muted-foreground" aria-hidden>
                    ×
                  </span>
                  <Input
                    aria-label={`Line ${i + 1} price each`}
                    type="number"
                    step="0.01"
                    placeholder="0.00"
                    className="min-w-0 flex-1 sm:w-28 sm:flex-none"
                    value={item.price}
                    onChange={(e) => set({ price: e.target.value })}
                  />
                  {line.quantity !== null && line.quantity !== 1 && line.amountCents !== 0 && (
                    <span className="shrink-0 text-sm tabular-nums text-muted-foreground">
                      {fmtCents(line.amountCents)}
                    </span>
                  )}
                  {items.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="shrink-0 px-2 touch:min-h-11 touch:min-w-11"
                      aria-label={`Remove line ${i + 1}`}
                      onClick={() => setItems(items.filter((_, j) => j !== i))}
                    >
                      <Trash2 className="h-4 w-4 shrink-0" />
                    </Button>
                  )}
                </div>
              );
            })}
            {badQuantity && (
              <p className="text-xs text-destructive">
                A quantity is a number above zero with at most two decimal places.
              </p>
            )}
            {linesProblem && (
              <p role="alert" className="text-xs text-destructive">
                {linesProblem}
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              For a discount, add a line with a minus price, such as -5.00.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setItems([...items, blankLine])}
            >
              <Plus className="mr-1 h-3.5 w-3.5 shrink-0" /> Add line
            </Button>
          </div>
          {parsedItems.length > 0 && (
            <p className="text-sm font-medium">Total: {fmtCents(totalCents)}</p>
          )}
          {clientId && (
            <label className="flex min-h-11 items-start gap-3 text-sm">
              <Checkbox
                id="new-invoice-send-now"
                className="mt-0.5"
                checked={willEmail}
                disabled={!pickedEmail}
                onCheckedChange={(v) => setSendNow(v === true)}
              />
              <span className="min-w-0">
                {pickedEmail ? (
                  <>
                    Email it to <span className="break-all font-medium">{pickedEmail}</span> now,
                    with a link to pay
                  </>
                ) : (
                  <>This client has no email address, so the invoice will not be sent.</>
                )}
              </span>
            </label>
          )}
        </div>
        <DialogFooter>
          <Button
            disabled={
              !clientId ||
              parsedItems.length === 0 ||
              badQuantity ||
              !!linesProblem ||
              createM.isPending
            }
            onClick={() => {
              // isPending reaches the button a render later; a second click
              // inside that gap would start a second request.
              if (createM.isPending || submitting.current) return;
              submitting.current = true;
              createM.mutate();
            }}
          >
            {createM.isPending
              ? willEmail
                ? "Creating and sending…"
                : "Creating…"
              : `${willEmail ? "Create and send" : "Create invoice"}${totalCents > 0 ? ` · ${fmtCents(totalCents)}` : ""}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The client's work no invoice covers yet, each row a tick box that adds
 *  its lines to the invoice. Listing it is the point: work that is not on an
 *  invoice is visible before the end of the cycle, not discovered after. */
function UninvoicedWorkList({
  loading,
  failed = false,
  onRetry,
  work,
  ticked,
  onToggle,
}: {
  loading: boolean;
  failed?: boolean;
  onRetry?: () => void;
  work: Awaited<ReturnType<typeof listUninvoicedWork>> | undefined;
  ticked: Set<string>;
  onToggle: (key: string, lines: VisitInvoiceLine[], visitId?: string) => void;
}) {
  const rows = [
    ...(work?.visits ?? []).map((v) => ({
      key: v.visitId,
      label: `${v.status === "skipped" ? "Skipped visit" : "Visit"} on ${formatDay(v.scheduledOn)}`,
      cents: v.totalCents,
      lines: v.lines,
      visitId: v.visitId as string | undefined,
    })),
    ...(work?.addons ?? []).map((a) => ({
      key: a.addonChargeId!,
      label: formatLineItemDescription(a.description),
      cents: a.amountCents,
      lines: [a],
      visitId: undefined,
    })),
  ];
  return (
    <div className="space-y-1">
      <label className="text-xs font-medium text-muted-foreground">Work not yet invoiced</label>
      {loading ? (
        <Skeleton className="h-11 w-full" />
      ) : failed && !work ? (
        <LoadError what="this client's uninvoiced work" onRetry={() => onRetry?.()} />
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nothing for this client is waiting to be invoiced.
        </p>
      ) : (
        <div className="max-h-56 space-y-1 overflow-y-auto rounded-md border p-2">
          {rows.map((r) => (
            <label key={r.key} className="flex min-h-11 items-center gap-3 text-sm">
              <Checkbox
                checked={ticked.has(r.key)}
                onCheckedChange={() => onToggle(r.key, r.lines, r.visitId)}
              />
              <span className="min-w-0 flex-1 truncate">{r.label}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {fmtCents(r.cents)}
              </span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

type InvoiceListRow = Awaited<ReturnType<typeof listInvoices>>[number];

// The Invoices CSV. "Invoice number" is the INV-1042 the client was sent and
// the deposit slip says; "Invoice ID" stays for anyone matching rows by id.
const INVOICE_CSV_HEADERS = [
  "Invoice number",
  "Invoice ID",
  "Client",
  "Status",
  "Period start",
  "Period end",
  "Total",
  "Amount paid",
  "Balance due",
  "Issued",
  "Due",
  "Paid",
];

function invoiceCsvRow(inv: InvoiceListRow): string[] {
  const client = Array.isArray(inv.clients) ? inv.clients[0] : inv.clients;
  return [
    invoiceNumberLabel(inv),
    inv.id,
    client?.display_name ?? "",
    inv.status,
    inv.period_start ?? "",
    inv.period_end ?? "",
    ((inv.total_cents ?? 0) / 100).toFixed(2),
    ((inv.amount_paid_cents ?? 0) / 100).toFixed(2),
    // What is still open: zero for a paid, void or draft invoice.
    (invoiceOutstandingCents(inv) / 100).toFixed(2),
    (inv.issued_at ?? "").slice(0, 10),
    inv.due_on ?? "",
    (inv.paid_at ?? "").slice(0, 10),
  ];
}

/** Clickable summary stat: clicking applies (or clears) the matching status filter. */
function StatCard({
  label,
  value,
  sub,
  active,
  destructive = false,
  onClick,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  active: boolean;
  destructive?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        // Compact below `sm`. Measured on a 430pt phone: three of these
        // stacked full-width, plus the filter panel, pushed the first invoice
        // off the bottom of the screen entirely -- a page called Invoices that
        // opens on no invoices. They stay CONTROLS, not decoration: each one
        // still toggles its status filter, which is why they are not simply
        // hidden on a phone.
        "basis-0 grow rounded-xl border bg-card text-left shadow-sm transition-colors hover:bg-muted/30",
        "max-sm:min-h-11 max-sm:p-2 p-4",
        destructive && "border-destructive/30 bg-destructive/5 hover:bg-destructive/10",
        active && "ring-2 ring-primary/50",
      )}
    >
      <SectionLabel className="max-sm:text-3xs">{label}</SectionLabel>
      <div
        className={cn(
          "mt-1 whitespace-nowrap font-semibold tabular-nums text-2xl max-sm:mt-0.5 max-sm:text-base",
          destructive && "text-destructive",
        )}
      >
        {value}
      </div>
      {/* The explanatory line is what makes these cards tall. On a phone the
          number is the point, and "5 invoices open" under a card labelled Open
          invoices reading 5 is the least load-bearing sentence on the page. */}
      {sub && <div className="mt-0.5 text-xs text-muted-foreground max-sm:hidden">{sub}</div>}
    </button>
  );
}

function InvoicesPage() {
  const navigate = useNavigate();
  const motionList = useMotionList<HTMLDivElement>();
  const { confirm, dialog } = useConfirmDialog();
  const { ask: askPayment, dialog: paymentDialog } = useRecordPaymentDialog();
  const list = useServerFn(listInvoices);
  const collectedFn = useServerFn(getCollectedThisMonth);
  const orgFn = useServerFn(getMyOrg);
  const gen = useServerFn(generateInvoicesForOrg);
  const voidBulk = useServerFn(bulkVoidInvoices);
  const paidBulk = useServerFn(bulkMarkInvoicesPaid);
  const voidOne = useServerFn(voidInvoice);
  const emailFn = useServerFn(sendInvoiceEmail);
  const statusFn = useServerFn(getEmailSendStatus);
  const qc = useQueryClient();

  const [through, setThrough] = useState(() => new Date().toISOString().slice(0, 10));
  const [status, setStatus] = useState<StatusKey>("all");
  const [search, setSearch] = useState("");
  // Typed text shows at once; the list re-filters behind it (see the same
  // note on /clients).
  const deferredSearch = useDeferredValue(search);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Counted, not merely "are any set": the trigger has to say HOW MANY, or a
  // filtered-empty list looks like missing data.
  const activeFilterCount =
    (search ? 1 : 0) + (from ? 1 : 0) + (to ? 1 : 0) + (status !== "all" ? 1 : 0);
  // Row click opens the shared invoice drawer (QA round 8) instead of
  // navigating away; "Open full invoice" inside goes to the page.
  const [drawerInvoiceId, setDrawerInvoiceId] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const orgQ = useQuery({ queryKey: ["my-org"], queryFn: () => orgFn(), staleTime: 60_000 });
  const invQ = useQuery({ queryKey: ["invoices"], queryFn: () => list() });
  // IMP-10: collected money is a question about PAYMENTS, so it is asked of the
  // server rather than derived from the invoice list in the browser. The old
  // client-side scan dated invoices by `paid_at ?? period_end` against a UTC
  // month prefix, could not see a refund, and only ever summed the invoices
  // that happened to be loaded.
  const collectedQ = useQuery({
    queryKey: ["invoices", "collected-mtd"],
    queryFn: () => collectedFn(),
    staleTime: 60_000,
  });

  const genM = useMutation({
    mutationFn: async () => {
      const org = orgQ.data?.organization;
      if (!org) throw new Error("No organization");
      return gen({ data: { orgId: org.id, through } });
    },
    onSuccess: (r) => {
      // "Generated 0 invoice(s)" with success styling read as "nothing is
      // owed" to a first-time operator (P3.1) — say what it actually means.
      if (r.generated === 0) {
        toast.info(
          "No invoices to generate. This bills completed, unbilled visits. To charge a client directly, use New invoice.",
          { duration: 8000 },
        );
      } else {
        toast.success(`Generated ${r.generated} invoice(s)`);
      }
      setAdvancedOpen(false);
      qc.invalidateQueries({ queryKey: ["invoices"] });
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  const stats = useMemo(() => {
    const all = invQ.data ?? [];
    let outstandingCents = 0;
    let openCount = 0;
    let draftCount = 0;
    for (const inv of all) {
      if (inv.status === "open") {
        openCount += 1;
        // Shared AR math (B1): open balance net of applied credit, identical
        // to the Dashboard "AR open" card and Reports "Outstanding". Counting
        // invoices is genuinely an invoice question, so it stays here.
        outstandingCents += invoiceOutstandingCents(inv as any);
      } else if (inv.status === "draft") {
        draftCount += 1;
      }
    }
    return { outstandingCents, openCount, draftCount };
  }, [invQ.data]);

  const toggleStatusFilter = (s: StatusKey) => setStatus((prev) => (prev === s ? "all" : s));

  const filtered = useMemo(() => {
    const s = deferredSearch.trim().toLowerCase();
    return (invQ.data ?? []).filter((inv) => {
      if (status !== "all" && inv.status !== status) return false;
      if (from && (inv.period_end ?? "") < from) return false;
      if (to && (inv.period_end ?? "") > to) return false;
      if (s) {
        const client = Array.isArray(inv.clients) ? inv.clients[0] : inv.clients;
        const name = (client?.display_name ?? "").toLowerCase();
        if (!name.includes(s)) return false;
      }
      return true;
    });
  }, [invQ.data, status, deferredSearch, from, to]);

  // The phone's cards, most actionable first: see src/lib/invoice-order.ts.
  // The table keeps newest first, where columns and the status filter do the
  // sorting a phone cannot.
  const orgTodayIso = useOrgToday();
  const phoneOrder = useMemo(
    () => byWhatNeedsDoing(filtered, orgTodayIso),
    [filtered, orgTodayIso],
  );

  const filtersActive = Boolean(search || from || to || status !== "all");
  const resetFilters = () => {
    setSearch("");
    setFrom("");
    setTo("");
    setStatus("all");
  };

  // Shared multi-select hook (same plumbing as Clients / Leads / Visits).
  // Selection clears whenever a filter changes so a bulk void/mark-paid never
  // silently mutates rows that were filtered out of view.
  const visibleIds = useMemo(() => filtered.map((i) => i.id), [filtered]);
  const sel = useRowSelection(visibleIds, `${status}|${search}|${from}|${to}`);
  const { selectedIds, allSelected: allVisibleSelected, toggleAll } = sel;
  const selectedRows = useMemo(() => filtered.filter((i) => sel.isSelected(i.id)), [filtered, sel]);
  const totalSelected = selectedRows.reduce((sum, i) => sum + (i.total_cents ?? 0), 0);
  const selectedOpen = selectedRows.filter((i) => i.status === "open");

  // A void/paid changes every money surface at once — refresh the summary
  // cards too, not just the table.
  const refreshMoney = () => {
    qc.invalidateQueries({ queryKey: ["invoices"] });
    qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
    qc.invalidateQueries({ queryKey: ["billing-summary"] });
  };

  const voidM = useMutation({
    mutationFn: () => voidBulk({ data: { ids: selectedIds } }),
    onSuccess: (r) => {
      // All-fail must not read as green success.
      if (r.failed) toast.error(`Voided ${r.ok} of ${r.ok + r.failed} — ${r.failed} skipped`);
      else toast.success(`Voided ${r.ok}`);
      sel.clear();
      refreshMoney();
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  const paidM = useMutation({
    mutationFn: (how: RecordPaymentAnswer) => paidBulk({ data: { ids: selectedIds, ...how } }),
    onSuccess: (r) => {
      if (r.failed)
        toast.error(`Recorded ${r.ok} of ${r.ok + r.failed} payments, ${r.failed} skipped`);
      else toast.success(`Recorded ${r.ok} payment${r.ok === 1 ? "" : "s"}`);
      // Separate from `failed`, and deliberately not silent. These invoices ARE
      // paid; what did not happen is the cancellation of the pay-page intent,
      // so the client can still press Pay and be charged a second time, and
      // that charge is recorded nowhere. The office needs to hear it now, while
      // it can still cancel the intent in Stripe.
      if (r.tipFailed) toast.error("The payment was recorded, but the tip was not saved.");
      if (r.intentStillLive?.length) {
        const n = r.intentStillLive.length;
        toast.warning(
          `${n} of those still ${n === 1 ? "has" : "have"} a live payment link. Cancel ${n === 1 ? "it" : "them"} in Stripe, or the client can still be charged.`,
          { duration: 15000 },
        );
      }
      sel.clear();
      refreshMoney();
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  // Bulk send: loops the existing single-invoice sendInvoiceEmail over the
  // selected OPEN invoices (draft/paid/void rows are skipped) — same server
  // fn + permission gate as the per-row "Send to client" action.
  const sendM = useMutation({
    mutationFn: async (ids: string[]) => {
      const results = await Promise.allSettled(
        ids.map((invoiceId) => emailFn({ data: { invoiceId, reminder: false } })),
      );
      // Queued is not sent (#612): a row reads Sent once the provider has
      // taken its email, and one that could not be queued says so.
      const ok = results.filter((r) => r.status === "fulfilled" && r.value.ok).length;
      return { ok, failed: results.length - ok };
    },
    onSuccess: (r) => {
      if (r.failed)
        toast.warning(
          `${r.failed} of ${r.ok + r.failed} invoices not sent: the email did not go out. Copy each one's pay link and send it yourself.`,
          { duration: 15000 },
        );
      if (r.ok)
        toast.success(
          `Queued ${r.ok} invoice email${r.ok === 1 ? "" : "s"}. Each shows as Sent once the email provider takes it.`,
        );
      sel.clear();
      qc.invalidateQueries({ queryKey: ["invoices"] });
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  const exportSelectedCsv = () =>
    downloadCsv(
      `invoices-selected-${new Date().toISOString().slice(0, 10)}.csv`,
      INVOICE_CSV_HEADERS,
      selectedRows.map(invoiceCsvRow),
    );

  // ── Per-row ••• actions (Salesforce-style row actions) ────────────────────
  // These reuse the exact server fns the drawer / bulk bar already use:
  // sendInvoiceEmail, bulkMarkInvoicesPaid (with one id), voidInvoice.
  const rowEmailM = useMutation({
    mutationFn: (v: { invoiceId: string; reminder: boolean }) => emailFn({ data: v }),
    // The queue processor stamps sent_at when the provider takes the email
    // (#612), so the row's Sent chip is refreshed then, not on queueing.
    onSuccess: (r, v) =>
      reportQueuedSend(r, {
        what: v.reminder ? "Reminder" : "Invoice",
        poll: statusFn,
        onSent: () => qc.invalidateQueries({ queryKey: ["invoices"] }),
      }),
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });
  // One invoice from its row: the row's updated_at as it was when the
  // action was picked goes with it, so a payment or void somebody else saved
  // since is refused rather than overwritten (#655).
  const rowPaidM = useMutation({
    mutationFn: (v: { id: string; version?: string | null } & RecordPaymentAnswer) => {
      const { id, version, ...how } = v;
      return paidBulk({
        data: {
          ids: [id],
          ...how,
          ...(version !== undefined ? { expectedVersion: version } : {}),
        },
      });
    },
    onSuccess: (r) => {
      if (!r.ok) toast.error(r.refusal ?? "The payment could not be recorded");
      else if (r.partial?.length)
        toast.success("Partial payment recorded. The rest stays open on the invoice");
      else toast.success("Payment recorded. Invoice paid");
      if (r.tipFailed) toast.error("The payment was recorded, but the tip was not saved.");
      if (r.intentStillLive?.length) {
        toast.warning(
          "The payment link for this invoice is still live. Cancel it in Stripe, or the client can still be charged.",
          { duration: 15000 },
        );
      }
      refreshMoney();
    },
    onError: (e: Error) => toastSaveError(e, refreshMoney),
  });
  const rowVoidM = useMutation({
    mutationFn: ({ id, version }: { id: string; version?: string | null }) =>
      voidOne({
        data: { id, ...(version !== undefined ? { expectedVersion: version } : {}) },
      }),
    onSuccess: () => {
      toast.success("Invoice voided");
      refreshMoney();
    },
    onError: (e: Error) => toastSaveError(e, refreshMoney),
  });

  /** ••• items for one row; open invoices only (mirrors the drawer's gating).
   *  "Open full invoice" + "Copy pay link" are built into InvoiceRow itself. */
  const rowActions = (inv: (typeof filtered)[number]): RowAction[] => {
    if (inv.status !== "open") return [];
    const client = Array.isArray(inv.clients) ? inv.clients[0] : inv.clients;
    const busy = rowEmailM.isPending || rowPaidM.isPending || rowVoidM.isPending;
    // No address: both sends would be refused, so offer to add one (#1065).
    // undefined is "not loaded", and claims nothing.
    const noEmail = client?.primary_email !== undefined && !client.primary_email?.trim();
    const sendActions: RowAction[] = [
      {
        label: inv.sent_at ? "Send to client" : inv.send_after ? "Send now" : "Send to client",
        disabled: busy,
        onSelect: async () => {
          // Same grace-window bypass confirm as the drawer: emailing a held
          // invoice force-sends it ahead of its scheduled date.
          if (!inv.sent_at && inv.send_after) {
            const ok = await confirm({
              title: "Send this invoice now?",
              description: sendNowDescription(
                inv,
                orgTodayIso,
                client?.display_name ?? "the client",
                formatDay(inv.send_after),
              ),
              confirmLabel: "Send now",
            });
            if (!ok) return;
          }
          rowEmailM.mutate({ invoiceId: inv.id, reminder: false });
        },
      },
      {
        label: "Send reminder",
        disabled: busy,
        onSelect: () => rowEmailM.mutate({ invoiceId: inv.id, reminder: true }),
      },
    ];
    return [
      ...(noEmail
        ? [
            {
              label: "Add an email",
              onSelect: () =>
                navigate({
                  to: "/clients/$clientId",
                  params: { clientId: inv.client_id },
                  search: { edit: true },
                }),
            },
          ]
        : sendActions),
      {
        label: "Record payment",
        disabled: busy,
        onSelect: async () => {
          const owed = invoiceDueCents(inv);
          const version = inv.updated_at;
          const how = await askPayment({
            amountLine: `${fmtCents(owed, inv.currency ?? "usd")} is still owed by ${client?.display_name ?? "this client"}. The invoice is marked paid when the balance reaches zero. A payment can't be undone here.`,
            balanceCents: owed,
          });
          if (how) rowPaidM.mutate({ id: inv.id, version, ...how });
        },
      },
      {
        label: "Void",
        destructive: true,
        disabled: busy,
        onSelect: async () => {
          const version = inv.updated_at;
          if (
            await confirm({
              title: "Void this invoice?",
              description:
                "Voiding removes this invoice from the client's balance and can't be undone.",
              destructive: true,
              confirmLabel: "Void invoice",
            })
          )
            rowVoidM.mutate({ id: inv.id, version });
        },
      },
    ];
  };

  return (
    <>
      <PullToRefresh />
      {dialog}
      {paymentDialog}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Invoices</h1>
          <p className="text-sm text-muted-foreground">
            Invoices generate automatically on each client's cadence.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            disabled={!filtered.length}
            onClick={() =>
              downloadCsv(
                `invoices-${new Date().toISOString().slice(0, 10)}.csv`,
                INVOICE_CSV_HEADERS,
                filtered.map(invoiceCsvRow),
              )
            }
          >
            <Download className="mr-1 h-4 w-4 shrink-0" /> Export CSV
          </Button>
          {/* Invoice at completion (#605): a visit is invoiced from the visit.
              Generate from visits is the catch-up for anything left over, so
              it stays in an overflow dialog. */}
          <Dialog open={advancedOpen} onOpenChange={setAdvancedOpen}>
            <DialogTrigger asChild>
              <Button variant="ghost" size="sm" aria-label="Advanced invoicing actions">
                <MoreHorizontal className="h-4 w-4 shrink-0" />
              </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>Generate from visits</DialogTitle>
                <DialogDescription>
                  Invoice each visit when it is done, from the visit. This bills every completed
                  visit that is not on an invoice yet, through a date. A visit already on an invoice
                  is never billed again.
                </DialogDescription>
              </DialogHeader>
              <div className="flex items-end gap-2">
                <div>
                  <label htmlFor="invoices-through" className="text-xs text-muted-foreground">
                    Through
                  </label>
                  <Input
                    id="invoices-through"
                    type="date"
                    className="h-9 w-40"
                    value={through}
                    onChange={(e) => setThrough(e.target.value)}
                  />
                </div>
                <HelpTip article="generate-invoices" />
              </div>
              <DialogFooter>
                <Button variant="secondary" onClick={() => genM.mutate()} disabled={genM.isPending}>
                  {genM.isPending ? "Generating…" : "Generate from visits"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          {/* The primary action first on a phone, where this row wraps and
              Export CSV used to lead it. At a desk it stays at the right-hand
              end, where a primary button is looked for. */}
          <div className="max-md:order-first">
            <NewInvoiceDialog />
          </div>
        </div>
      </div>

      {/* Cash and checks a tech recorded at a stop, waiting to be confirmed
          and applied. Nothing at all when there are none. */}
      <FieldCollectionsCard />

      {/* Summary stats — click one to filter by that status.

          A wrapping row, not a grid. `grid-cols-3` gave each card a third of
          the column whatever its number needed, and a third of a 320px phone
          is 90px: on the hosted Linux runner's fonts "$12,384.00" is about
          100px, so it ran out of its card and the page scrolled sideways
          (324px at 320, 350px in a 344px column at 360). The same was true of
          `lg:grid-cols-4` beside the sidebar at 1024. Here every card is
          `basis-0 grow` — equal shares of the row — but never narrower than
          its own number, and when the three numbers do not fit on one line
          the last card wraps to the next, full width. In a row wherever they
          fit (a 430pt phone, every laptop); reflowed, not overflowed, where
          they do not. */}
      <div className="flex flex-wrap gap-2 sm:gap-3">
        {/* A bone, never a figure, until the read that figure comes from has
            answered: "Outstanding $0.00" over a skeleton list is a claim that
            nobody owes anything (#420, F-05). A dash after a failed read, with
            the Retry under the row. */}
        <StatCard
          label="Outstanding"
          value={
            invQ.data ? fmtCents(stats.outstandingCents) : invQ.isError ? "-" : <KpiValueBone />
          }
          sub="Awaiting payment"
          destructive={!!invQ.data && stats.outstandingCents > 0}
          active={status === "open"}
          onClick={() => toggleStatusFilter("open")}
        />
        <StatCard
          label="Open invoices"
          value={invQ.data ? String(stats.openCount) : invQ.isError ? "-" : <KpiValueBone />}
          sub={
            !invQ.data ? (
              <Skeleton className="h-4 w-24" />
            ) : stats.openCount === 1 ? (
              "1 invoice open"
            ) : (
              `${stats.openCount} invoices open`
            )
          }
          active={status === "open"}
          onClick={() => toggleStatusFilter("open")}
        />
        <StatCard
          label="Collected this month"
          value={
            collectedQ.data ? (
              fmtCents(collectedQ.data.netCents)
            ) : collectedQ.isError ? (
              "-"
            ) : (
              <KpiValueBone />
            )
          }
          // When something came back, say so on the card. A figure that is
          // lower than expected with no explanation is the thing an owner
          // chases support about.
          sub={
            !collectedQ.data ? (
              collectedQ.isError ? undefined : (
                <Skeleton className="h-4 w-28" />
              )
            ) : collectedQ.data.reversalCount > 0 ? (
              `${fmtCents(collectedQ.data.grossCents)} received, ${fmtCents(
                collectedQ.data.refundsCents,
              )} refunded`
            ) : collectedQ.data.paymentCount === 1 ? (
              "1 payment received"
            ) : (
              `${collectedQ.data.paymentCount} payments received`
            )
          }
          active={status === "paid"}
          onClick={() => toggleStatusFilter("paid")}
        />
        {stats.draftCount > 0 && (
          <StatCard
            label="Drafts"
            value={String(stats.draftCount)}
            sub="Not yet issued"
            active={status === "draft"}
            onClick={() => toggleStatusFilter("draft")}
          />
        )}
      </div>
      {collectedQ.isError && !collectedQ.data && invQ.data && (
        <LoadError
          what="this month's collected total"
          onRetry={() => collectedQ.refetch()}
          retrying={collectedQ.isFetching}
        />
      )}

      {/* ── FILTERS ────────────────────────────────────────────────────────
          Open on a laptop, folded on a phone. Measured at 430pt: a search
          field, six status buttons and two date inputs come to roughly a full
          screen of controls sitting between the page title and the first
          invoice. Almost nobody arrives at Invoices to set a date range; they
          arrive to look at invoices.

          The count on the trigger is the part that makes folding safe — a
          filtered list with the filters hidden is how somebody concludes their
          invoices have vanished. */}
      <button
        type="button"
        onClick={() => setFiltersOpen((v) => !v)}
        aria-expanded={filtersOpen}
        aria-controls="invoices-filters"
        className="flex min-h-11 items-center justify-between rounded-xl border bg-card px-3 text-sm shadow-sm sm:hidden"
      >
        <span className="flex items-center gap-2">
          <SlidersHorizontal className="h-4 w-4 shrink-0" />
          Filters
          {activeFilterCount > 0 && (
            <span className="rounded-full bg-primary px-1.5 py-0.5 text-2xs font-semibold text-primary-foreground">
              {activeFilterCount}
            </span>
          )}
        </span>
        <ChevronDown className={cn("h-4 w-4 transition-transform", filtersOpen && "rotate-180")} />
      </button>

      <div
        id="invoices-filters"
        className={cn(
          "flex-wrap items-end gap-3 rounded-xl border bg-card p-3 shadow-sm sm:flex",
          filtersOpen ? "flex" : "hidden",
        )}
      >
        <div className="min-w-[200px] flex-1">
          <label htmlFor="invoices-search" className="text-xs text-muted-foreground">
            Search client
          </label>
          <Input
            id="invoices-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Client name…"
          />
        </div>
        <div>
          <span className="text-xs text-muted-foreground">Status</span>
          <div className="flex flex-wrap gap-1">
            {(["all", ...STATUSES] as StatusKey[]).map((s) => (
              <Button
                key={s}
                type="button"
                size="sm"
                variant={status === s ? "default" : "outline"}
                onClick={() => setStatus(s)}
              >
                {statusLabel(s)}
              </Button>
            ))}
          </div>
        </div>
        {/* A width of their own (native-r2-10). Bare wrappers were sized by
            their labels while iOS WebKit's date control kept a wider
            intrinsic width, so on an iPad "Period from" ran under "Period to"
            and "Period to" out past the card. 10rem holds "Oct 30, 2026";
            two of them still wrap on a 320px phone rather than overflow. */}
        <div className="w-40 shrink-0">
          <label htmlFor="invoices-from" className="text-xs text-muted-foreground">
            Period from
          </label>
          <Input
            id="invoices-from"
            type="date"
            className={DATE_FILTER_INPUT}
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </div>
        <div className="w-40 shrink-0">
          <label htmlFor="invoices-to" className="text-xs text-muted-foreground">
            Period to
          </label>
          <Input
            id="invoices-to"
            type="date"
            className={DATE_FILTER_INPUT}
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </div>
        {filtersActive && (
          <Button variant="ghost" size="sm" onClick={resetFilters}>
            Reset
          </Button>
        )}
      </div>

      {/* Bulk action bar */}
      {selectedIds.length > 0 && (
        <div className="flex items-center justify-between rounded-xl border bg-accent/40 px-4 py-2 text-sm shadow-sm">
          <div>
            <span className="font-medium">{selectedIds.length} selected</span>
            <span className="ml-3 tabular-nums text-muted-foreground">
              Total {fmtCents(totalSelected)}
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={exportSelectedCsv}>
              <Download className="mr-1 h-4 w-4 shrink-0" /> Export CSV
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={sendM.isPending || selectedOpen.length === 0}
              title={selectedOpen.length === 0 ? "Only open invoices can be emailed" : undefined}
              onClick={async () => {
                const skipped = selectedIds.length - selectedOpen.length;
                if (
                  await confirm({
                    title: `Send ${selectedOpen.length} invoice${selectedOpen.length === 1 ? "" : "s"}?`,
                    description: `Emails each open invoice to its client now${
                      skipped
                        ? `. ${skipped} non-open selected invoice${skipped === 1 ? " is" : "s are"} skipped`
                        : ""
                    }.`,
                    confirmLabel: "Send invoices",
                  })
                )
                  sendM.mutate(selectedOpen.map((i) => i.id));
              }}
            >
              {sendM.isPending ? "Sending…" : "Send invoices"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                // Same question as the per-row action: this records money.
                const n = selectedIds.length;
                const how = await askPayment({
                  title: `Record ${n} payment${n === 1 ? "" : "s"}`,
                  amountLine: `The open balance on each of ${n} invoice${n === 1 ? "" : "s"}, received the same way on the same day. They are marked paid, and it can't be undone here.`,
                  confirmLabel: `Record ${n === 1 ? "payment" : "payments"}`,
                });
                if (how) paidM.mutate(how);
              }}
              disabled={paidM.isPending}
            >
              Record payment
            </Button>
            <Button
              size="sm"
              variant="destructive"
              onClick={async () => {
                if (
                  await confirm({
                    title: `Void ${selectedIds.length} invoice(s)?`,
                    destructive: true,
                    confirmLabel: "Void invoices",
                  })
                )
                  voidM.mutate();
              }}
              disabled={voidM.isPending}
            >
              Void
            </Button>
            <Button size="sm" variant="ghost" onClick={sel.clear}>
              Clear
            </Button>
          </div>
        </div>
      )}

      {!invQ.data ? (
        invQ.isError ? (
          <LoadError
            what="your invoices"
            onRetry={() => invQ.refetch()}
            retrying={invQ.isFetching}
          />
        ) : (
          <ListSkeleton breakpoint="md" columns={6} />
        )
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={FileText}
          title={filtersActive ? "No invoices match" : "No invoices yet"}
          description={
            filtersActive
              ? "Try widening the search, status, or period filters."
              : "Invoice a visit when it is done, from the visit. Anything not invoiced is billed when the client's cycle ends. Use New invoice to bill a client directly."
          }
          actionLabel={filtersActive ? "Reset filters" : undefined}
          onAction={filtersActive ? resetFilters : undefined}
        />
      ) : (
        <>
          {/* Mobile Phase 2: below `md` invoices render as tap-through cards
              (shared InvoiceCard — same data, ••• actions, and drawer as the
              table rows). Bulk-select stays via the card checkbox. */}
          <div ref={motionList} className="motion-list space-y-3 md:hidden">
            <label className="flex min-h-10 items-center gap-2 px-1 text-xs text-muted-foreground">
              <Checkbox
                checked={allVisibleSelected}
                onCheckedChange={toggleAll}
                aria-label="Select all invoices"
              />
              Select all
            </label>
            {phoneOrder.map((inv) => (
              <InvoiceCard
                key={inv.id}
                invoice={inv}
                selectable
                selected={sel.isSelected(inv.id)}
                onToggleSelect={(next) => sel.toggle(inv.id, next)}
                onOpen={setDrawerInvoiceId}
                actions={rowActions(inv)}
              />
            ))}
          </div>
          <div className="relative overflow-x-auto rounded-xl border bg-card shadow-sm max-md:hidden">
            <table className="w-full text-sm min-w-[720px]">
              <thead className="border-b bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="w-10 px-4 py-2 max-xl:px-3">
                    <Checkbox
                      checked={allVisibleSelected}
                      onCheckedChange={toggleAll}
                      aria-label="Select all invoices"
                    />
                  </th>
                  <th className="px-4 py-2 max-xl:px-3 font-semibold">Client</th>
                  <th className="whitespace-nowrap px-4 py-2 max-xl:px-3 font-semibold">Invoice</th>
                  <th className="whitespace-nowrap px-4 py-2 max-xl:px-3 font-semibold">Period</th>
                  <th className="whitespace-nowrap px-4 py-2 max-xl:px-3 font-semibold">Due</th>
                  <th className="px-4 py-2 max-xl:px-3 text-right font-semibold">Total</th>
                  <th className="px-4 py-2 max-xl:px-3 font-semibold">Status</th>
                  <th className="w-28 px-4 py-2 max-xl:px-3 text-right font-semibold">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((inv) => (
                  <InvoiceRow
                    key={inv.id}
                    invoice={inv}
                    showClient
                    selectable
                    selected={sel.isSelected(inv.id)}
                    onToggleSelect={(next) => sel.toggle(inv.id, next)}
                    onOpen={setDrawerInvoiceId}
                    actions={rowActions(inv)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <InvoiceDrawer
        invoiceId={drawerInvoiceId}
        onClose={() => setDrawerInvoiceId(null)}
        onChanged={() => qc.invalidateQueries({ queryKey: ["invoices"] })}
      />
    </>
  );
}
