import { useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  getTenantDetail,
  listTenantNotes, addTenantNote, deleteTenantNote,
  listTenantFeatureFlags, setTenantFeatureFlag,
  listTenantInvoices, listTenantAudit,
  suspendTenant, reactivateTenant, grantGracePeriod, endGracePeriod, softDeleteTenant, restoreTenant,
  diffAuditJson,
  type TenantDetail, type TenantNote, type TenantFlagRow, type TenantInvoiceRow, type TenantAuditRow,
} from "@/lib/platform-tenant.functions";
import { startImpersonation } from "@/lib/platform.functions";
import { launchImpersonationTab } from "@/lib/impersonation-launch";
import { humanizeAuditAction, humanizeRole } from "@/lib/humanize";
import { useConfirmDialog } from "@/components/ConfirmDialog";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { ArrowLeft, ExternalLink, FileDown, MoreHorizontal, Trash2, Undo2, UserCog } from "lucide-react";
import { TenantStatusBadge } from "@/components/TenantStatusBadge";
import { TenantStripeCard } from "@/components/platform/TenantStripeCard";
import { TenantTextingCard } from "@/components/platform/TenantTextingCard";
import { auditActorLabel } from "@/lib/platform-audit";
import { pageTitle, useDocumentTitle } from "@/lib/page-title";
import i18n from "@/lib/i18n";
import { readableError } from "@/lib/readable-error";
import { PAGE_LOAD_FAILED } from "@/lib/admin-load-error";

export const Route = createFileRoute("/platform/tenants/$id")({
  head: () => ({ meta: [{ title: pageTitle("Tenant", "Platform admin") }, { name: "robots", content: "noindex" }] }),
  component: TenantDetailPage,
});

function fmtCents(cents: number, ccy = "USD") {
  return new Intl.NumberFormat(undefined, { style: "currency", currency: ccy.toUpperCase() }).format(cents / 100);
}
function fmtDate(iso: string | null) {
  if (!iso) return "-";
  return new Date(iso).toLocaleString(undefined, {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

function TenantDetailPage() {
  const { id } = Route.useParams();
  const qc = useQueryClient();
  const detailFn = useServerFn(getTenantDetail);
  const detail = useQuery({
    queryKey: ["platform", "tenant", id],
    queryFn: () => detailFn({ data: { organization_id: id } }),
  });
  useDocumentTitle(
    detail.data?.name ? pageTitle(detail.data.name, "Tenants", "Platform admin") : null,
  );

  if (detail.isLoading) return <div className="text-sm text-muted-foreground">Loading tenant…</div>;
  if (detail.isError) return <div className="text-sm text-destructive">{PAGE_LOAD_FAILED}</div>;
  const t = detail.data!;

  return (
    <div className="space-y-6">
      <TenantHeader
        t={t}
        onChange={() => {
          qc.invalidateQueries({ queryKey: ["platform", "tenant", id] });
          // Suspend / delete / restore all change which list this tenant is on;
          // without this the tenants page serves a cached row that says
          // otherwise until it happens to refetch.
          qc.invalidateQueries({ queryKey: ["platform", "tenants"] });
        }}
      />

      <Tabs defaultValue="overview" className="w-full">
        {/* Wrapping is a desktop answer for seven tabs. Below `md` it fought
            the scroller on TabsList — wrap and overflow-x together means the
            bar neither scrolls nor fits. */}
        <TabsList className="md:flex-wrap">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="users">Users</TabsTrigger>
          <TabsTrigger value="billing">Billing</TabsTrigger>
          <TabsTrigger value="invoices">Invoices</TabsTrigger>
          <TabsTrigger value="flags">Feature flags</TabsTrigger>
          <TabsTrigger value="notes">Notes</TabsTrigger>
          <TabsTrigger value="audit">Audit</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="space-y-4 pt-4"><OverviewTab t={t} /><TenantStripeCard orgId={id} /><TenantTextingCard orgId={id} /></TabsContent>
        <TabsContent value="users" className="pt-4"><UsersTab t={t} /></TabsContent>
        <TabsContent value="billing" className="space-y-4 pt-4"><BillingTab t={t} /><TenantStripeCard orgId={id} /></TabsContent>
        <TabsContent value="invoices" className="pt-4"><InvoicesTab orgId={id} /></TabsContent>
        <TabsContent value="flags" className="pt-4"><FlagsTab orgId={id} tenantName={t.name} /></TabsContent>
        <TabsContent value="notes" className="pt-4"><NotesTab orgId={id} /></TabsContent>
        <TabsContent value="audit" className="pt-4"><AuditTab orgId={id} /></TabsContent>
      </Tabs>
    </div>
  );
}

function TenantHeader({ t, onChange }: { t: TenantDetail; onChange: () => void }) {
  const suspendFn = useServerFn(suspendTenant);
  const reactivateFn = useServerFn(reactivateTenant);
  const graceFn = useServerFn(grantGracePeriod);
  const endGraceFn = useServerFn(endGracePeriod);
  const deleteFn = useServerFn(softDeleteTenant);
  const restoreFn = useServerFn(restoreTenant);
  const impersonateFn = useServerFn(startImpersonation);
  const [reason, setReason] = useState("");
  const [confirmName, setConfirmName] = useState("");
  const [graceDays, setGraceDays] = useState("14");
  const [deleteOpen, setDeleteOpen] = useState(false);

  const suspendM = useMutation({
    mutationFn: () => suspendFn({ data: { organization_id: t.id, reason } }),
    onSuccess: () => { toast.success("Tenant suspended"); setReason(""); onChange(); },
    onError: (e) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });
  const reactivateM = useMutation({
    mutationFn: () => reactivateFn({ data: { organization_id: t.id } }),
    onSuccess: () => {
      toast.success(
        t.grace_expires_at
          ? `${t.name} reactivated — their grace period was ended with it`
          : `${t.name} reactivated`,
      );
      onChange();
    },
    onError: (e) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });
  const graceM = useMutation({
    mutationFn: () => graceFn({ data: { organization_id: t.id, days: parseInt(graceDays, 10) } }),
    onSuccess: () => { toast.success(`Grace period granted (${graceDays} days)`); onChange(); },
    onError: (e) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });
  // Revoking the concession. The two outcomes are deliberately worded apart:
  // ending a live window changes what the tenant can do right now, clearing a
  // lapsed one only tidies the record, and reporting both as "grace ended"
  // would be the silent no-op this action exists to avoid.
  const endGraceM = useMutation({
    mutationFn: () => endGraceFn({ data: { organization_id: t.id } }),
    onSuccess: (res) => {
      toast.success(
        res.was_live
          ? `Grace period ended for ${t.name} — they can no longer add clients beyond their plan`
          : `Cleared the expired grace period on ${t.name} — it had already lapsed on ${fmtDate(res.ended_at)}, so nothing changed for them today`,
      );
      onChange();
    },
    onError: (e) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });
  const deleteM = useMutation({
    mutationFn: () => deleteFn({ data: { organization_id: t.id, confirm_name: confirmName } }),
    onSuccess: () => { toast.success(`${t.name} deleted`); setConfirmName(""); setDeleteOpen(false); onChange(); },
    onError: (e) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });
  // The way back out of the one-way door. Soft-delete hid this tenant from the
  // tenants list and disabled every other action on this page, so until now the
  // only thing an admin could do here was read.
  const restoreM = useMutation({
    mutationFn: () => restoreFn({ data: { organization_id: t.id } }),
    onSuccess: () => { toast.success(`${t.name} restored — it is back on the tenants list`); onChange(); },
    onError: (e) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });
  const [impersonateUser, setImpersonateUser] = useState<string>("");
  const impersonateM = useMutation({
    mutationFn: (targetUserId: string) =>
      launchImpersonationTab(impersonateFn as never, {
        organizationId: t.id,
        targetUserId,
      }),
    onSuccess: (res) => {
      toast.success(`Impersonating ${res.targetEmail} in a new tab`);
      setImpersonateUser("");
    },
    onError: (e) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  // Whether the window is still in force, which is the question
  // `org_can_add_client` asks (`grace_expires_at > now()`). A lapsed one is
  // inert to the gate and still shown, because it is still on the record and
  // still needs a way off it.
  const graceLive = !!t.grace_expires_at && new Date(t.grace_expires_at).getTime() > Date.now();

  return (
    <div className="flex flex-col gap-3">
      <Link to="/platform/tenants" className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4 shrink-0" /> Back to tenants
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          {/* An organization name plus two badges is more than 360px of one
              line, and the name is user-supplied. Wrap, and let the name
              itself break rather than setting the width of the header. */}
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="break-words text-2xl font-semibold">{t.name}</h1>
            <TenantStatusBadge status={t.billing_status} />
            {t.deleted_at && <Badge variant="destructive">Deleted {fmtDate(t.deleted_at)}</Badge>}
          </div>
          <div className="mt-1 text-sm text-muted-foreground">
            {t.plan_name ?? "No plan"} · {t.active_client_count} clients · {t.users.length} users
            {" · "}created {fmtDate(t.created_at)}
          </div>
          {t.suspended_reason && (
            <div className="mt-1 text-sm text-destructive">Suspended: {t.suspended_reason}</div>
          )}
          {/* Grace was only ever visible three tabs away on Overview, as a bare
              date with no indication of whether it was still in force. It is
              the one piece of tenant state that lets somebody past their plan
              limit, so it says so here, next to the button that ends it. */}
          {t.grace_expires_at && (
            <div className="mt-1 text-sm text-muted-foreground">
              {graceLive
                ? `Grace period: can add clients past the plan limit until ${fmtDate(t.grace_expires_at)}`
                : `Grace period expired ${fmtDate(t.grace_expires_at)}`}
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {/* A deleted tenant used to be a dead end: hidden from the tenants
              list, and every control below disabled. Restore is the only
              action that must be reachable in that state, so it comes first
              and is the only one not gated on `!t.deleted_at`. */}
          {t.deleted_at && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button size="sm" disabled={restoreM.isPending}>
                  <Undo2 className="mr-1 h-4 w-4 shrink-0" />
                  {restoreM.isPending ? "Restoring…" : "Restore tenant"}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Restore {t.name}?</AlertDialogTitle>
                  <AlertDialogDescription>
                    {t.name} was deleted on {fmtDate(t.deleted_at)}. Restoring puts it back on the
                    tenants list and gives its {t.users.length} user
                    {t.users.length === 1 ? "" : "s"} their app access back, subject to whatever
                    billing status it had before — it is currently{" "}
                    <strong>{t.billing_status}</strong>. Nothing else about the organization
                    changes.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction disabled={restoreM.isPending} onClick={() => restoreM.mutate()}>
                    Restore
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
          <AlertDialog onOpenChange={(open) => { if (!open) setImpersonateUser(""); }}>
            <AlertDialogTrigger asChild>
              <Button variant="outline" size="sm" disabled={impersonateM.isPending || !!t.deleted_at}>
                <UserCog className="mr-1 h-4 w-4 shrink-0" /> Impersonate
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Impersonate a user in {t.name}?</AlertDialogTitle>
                <AlertDialogDescription>
                  You'll open a read/write session AS the selected user in a new tab. Your own
                  platform-admin session in this tab is not affected. Everything you do is logged
                  to the audit trail.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <div className="space-y-1">
                <Label htmlFor="imp-user">User to impersonate</Label>
                <select
                  id="imp-user"
                  className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                  value={impersonateUser}
                  onChange={(e) => setImpersonateUser(e.target.value)}
                >
                  <option value="">Select a user…</option>
                  {t.users.map((u) => (
                    <option key={u.user_id} value={u.user_id}>
                      {(u.email ?? u.user_id)} ({u.role.replace(/_/g, " ")})
                    </option>
                  ))}
                </select>
                {t.users.length === 0 && (
                  <p className="text-xs text-muted-foreground">This tenant has no users to impersonate.</p>
                )}
              </div>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  disabled={!impersonateUser || impersonateM.isPending}
                  onClick={(e) => {
                    if (!impersonateUser) { e.preventDefault(); return; }
                    impersonateM.mutate(impersonateUser);
                  }}
                >
                  {impersonateM.isPending ? "Starting…" : "Impersonate"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          {(t.billing_status === "suspended" || t.billing_status === "canceled" || t.plan_status === "canceled") && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button size="sm" disabled={reactivateM.isPending || !!t.deleted_at}>
                  {reactivateM.isPending ? "Reactivating…" : "Reactivate"}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Reactivate {t.name}?</AlertDialogTitle>
                  {/* This used to fire on one unguarded click, and it now
                      revokes a grace period as well — a second consequence
                      nobody would have inferred from the word "Reactivate". */}
                  <AlertDialogDescription>
                    {t.name}'s {t.users.length} user{t.users.length === 1 ? "" : "s"} get their app
                    access back and the suspension reason is cleared. They go to{" "}
                    <strong>{t.stripe_subscription_id ? "active" : "free"}</strong>, because they{" "}
                    {t.stripe_subscription_id ? "have" : "have no"} Stripe subscription.
                    {t.grace_expires_at
                      ? ` Their grace period ${graceLive ? "ends now" : "date is cleared"} too — reactivating means the problem it was covering is resolved, so they go back to their plan's client limit rather than keeping an allowance until ${fmtDate(t.grace_expires_at)}.`
                      : ""}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction disabled={reactivateM.isPending} onClick={() => reactivateM.mutate()}>
                    Reactivate
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
          {t.billing_status !== "active" && t.billing_status !== "free" && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline" size="sm" disabled={graceM.isPending || !!t.deleted_at}>
                  Grant grace period
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Grant {t.name} a grace period?</AlertDialogTitle>
                  <AlertDialogDescription>
                    The tenant can keep adding clients until the grace period expires, giving
                    them time to reactivate their plan from their own Billing settings.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <div className="space-y-1">
                  <Label htmlFor="grace-days">Duration</Label>
                  <select
                    id="grace-days"
                    className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                    value={graceDays}
                    onChange={(e) => setGraceDays(e.target.value)}
                  >
                    <option value="7">7 days</option>
                    <option value="14">14 days</option>
                    <option value="30">30 days</option>
                  </select>
                </div>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction disabled={graceM.isPending} onClick={() => graceM.mutate()}>
                    Grant grace
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
          {/* Shown on `grace_expires_at` being set at all, not on it being
              live. An expired window is inert to the entitlement gate but is
              still a date on the record and still raises a Grace badge, and a
              control that vanishes at the moment the value goes stale leaves
              an admin reading a concession they have no way to clear. */}
          {t.grace_expires_at && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline" size="sm" disabled={endGraceM.isPending || !!t.deleted_at}>
                  {endGraceM.isPending ? "Ending…" : "End grace"}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>End {t.name}'s grace period?</AlertDialogTitle>
                  <AlertDialogDescription>
                    {graceLive ? (
                      <>
                        {t.name} can add clients past their plan limit until{" "}
                        {fmtDate(t.grace_expires_at)}. Ending it stops that now — the next client
                        they add is refused unless their plan allows it. Their plan, subscription
                        and{t.suspended_at ? " suspension" : " billing"} are not changed.
                      </>
                    ) : (
                      <>
                        {t.name}'s grace period already expired on {fmtDate(t.grace_expires_at)}, so
                        this changes nothing about what they can do today. It clears the leftover
                        date so the console stops showing a concession that is no longer in force.
                      </>
                    )}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction disabled={endGraceM.isPending} onClick={() => endGraceM.mutate()}>
                    {graceLive ? "End grace" : "Clear it"}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
          {t.billing_status !== "suspended" && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="destructive" size="sm" disabled={!!t.deleted_at}>Suspend</Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Suspend {t.name}?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Members will lose app access until reactivated. Data is preserved.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <div className="space-y-1">
                  <Label htmlFor="reason">Reason (required)</Label>
                  <Textarea id="reason" value={reason} onChange={(e) => setReason(e.target.value)}
                    placeholder="e.g. payment failed after grace period" />
                </div>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction disabled={!reason.trim() || suspendM.isPending} onClick={() => suspendM.mutate()}>
                    Suspend
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
          {/* Destructive Delete lives behind an overflow menu, one deliberate
              step away from the primary Impersonate/Suspend row (H5 #5). */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="More actions" disabled={!!t.deleted_at}>
                <MoreHorizontal className="h-4 w-4 shrink-0" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>More actions</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                disabled={!!t.deleted_at}
                onSelect={(e) => { e.preventDefault(); setDeleteOpen(true); }}
              >
                <Trash2 className="mr-2 h-4 w-4 shrink-0" /> Delete tenant
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <AlertDialog open={deleteOpen} onOpenChange={(o) => { setDeleteOpen(o); if (!o) setConfirmName(""); }}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Soft-delete {t.name}?</AlertDialogTitle>
                <AlertDialogDescription>
                  The tenant is hidden from lists but data is preserved. Type the organization name to confirm.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <Input value={confirmName} onChange={(e) => setConfirmName(e.target.value)} placeholder={t.name} />
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction disabled={confirmName.trim() !== t.name || deleteM.isPending}
                  onClick={() => deleteM.mutate()}>
                  Delete
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </div>
    </div>
  );
}

function OverviewTab({ t }: { t: TenantDetail }) {
  const rows: Array<[string, React.ReactNode]> = [
    ["Organization ID", <code className="text-xs">{t.id}</code>],
    ["Plan", t.plan_name ?? "-"],
    ["Active clients", t.active_client_count.toLocaleString()],
    ["Users", t.users.length.toLocaleString()],
    ["Stripe customer", t.stripe_customer_id ?? "-"],
    ["Stripe subscription", t.stripe_subscription_id ?? "-"],
    ["Grace expires", fmtDate(t.grace_expires_at)],
    ["Suspended at", fmtDate(t.suspended_at)],
    ["Created", fmtDate(t.created_at)],
  ];
  return (
    <Card><CardContent className="pt-(--card-pad)">
      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
        {/* Two of these values are single unbreakable tokens: a 36-character
            organization UUID and a Stripe subscription id. Their min-content
            width is the whole token, a flex item is never laid out narrower than
            that, and label plus value then exceeds a phone — so the row, the
            card and the page all scroll sideways. `break-all` gives the value
            somewhere to break; `shrink-0` stops the label being squeezed to one
            word per line while it does. */}
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4 border-b py-2 text-sm last:border-0 sm:last:border-b">
            <dt className="shrink-0 text-muted-foreground">{k}</dt>
            <dd className="break-all text-right font-medium">{v}</dd>
          </div>
        ))}
      </dl>
    </CardContent></Card>
  );
}

function UsersTab({ t }: { t: TenantDetail }) {
  return (
    <Card><CardContent className="pt-(--card-pad)">
      {t.users.length === 0 ? (
        <div className="text-sm text-muted-foreground">No users in this organization.</div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow><TableHead>Email</TableHead><TableHead>Role</TableHead><TableHead>Joined</TableHead><TableHead>Last sign-in</TableHead></TableRow>
          </TableHeader>
          <TableBody>
            {t.users.map((u) => (
              <TableRow key={u.user_id + u.role}>
                <TableCell className="font-medium">{u.email ?? <code className="text-xs">{u.user_id.slice(0, 8)}</code>}</TableCell>
                <TableCell><Badge variant="outline">{humanizeRole(u.role)}</Badge></TableCell>
                <TableCell className="text-sm text-muted-foreground">{fmtDate(u.created_at)}</TableCell>
                <TableCell className="text-sm text-muted-foreground">
                  {u.last_sign_in_at ? fmtDate(u.last_sign_in_at) : u.account_read ? "Never" : "-"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </CardContent></Card>
  );
}

function BillingTab({ t }: { t: TenantDetail }) {
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Subscription</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex justify-between border-b py-2">
          <span className="text-muted-foreground">Current plan</span>
          <span className="font-medium">{t.plan_name ?? "-"}</span>
        </div>
        <div className="flex justify-between border-b py-2">
          <span className="text-muted-foreground">Billing status</span>
          <TenantStatusBadge status={t.billing_status} />
        </div>
        <div className="flex justify-between gap-4 border-b py-2">
          <span className="shrink-0 text-muted-foreground">Stripe customer</span>
          <span className="break-all font-mono text-xs">{t.stripe_customer_id ?? "-"}</span>
        </div>
        <div className="flex justify-between gap-4 border-b py-2">
          <span className="shrink-0 text-muted-foreground">Stripe subscription</span>
          <span className="break-all font-mono text-xs">{t.stripe_subscription_id ?? "-"}</span>
        </div>
        <div className="pt-2 text-xs text-muted-foreground">
          Plan changes, coupons, and the Stripe portal are managed from the tenant's own Billing settings.
        </div>
      </CardContent>
    </Card>
  );
}

function InvoicesTab({ orgId }: { orgId: string }) {
  const fn = useServerFn(listTenantInvoices);
  const q = useQuery({
    queryKey: ["platform", "tenant", orgId, "invoices"],
    queryFn: () => fn({ data: { organization_id: orgId } }),
  });
  const rows: TenantInvoiceRow[] = q.data?.rows ?? [];
  return (
    <Card><CardContent className="pt-(--card-pad)">
      {q.isLoading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="text-sm text-muted-foreground">No platform invoices for this tenant.</div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Number</TableHead><TableHead>Status</TableHead>
              <TableHead className="text-right">Due</TableHead>
              <TableHead className="text-right">Paid</TableHead>
              <TableHead>Issued</TableHead><TableHead></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="font-medium">{r.number ?? r.id.slice(0, 8)}</TableCell>
                <TableCell><Badge variant="outline">{r.status}</Badge></TableCell>
                <TableCell className="text-right tabular-nums">{fmtCents(r.amount_due_cents, r.currency)}</TableCell>
                <TableCell className="text-right tabular-nums">{fmtCents(r.amount_paid_cents, r.currency)}</TableCell>
                <TableCell className="text-sm text-muted-foreground">{fmtDate(r.issued_at)}</TableCell>
                <TableCell>
                  {/* invoice_pdf has been selected by listTenantInvoices since
                      it was written and rendered nowhere — the one thing an
                      admin is asked for when a tenant queries a charge. */}
                  <div className="flex items-center gap-3 whitespace-nowrap">
                    {r.hosted_invoice_url && (
                      <a href={r.hosted_invoice_url} target="_blank" rel="noreferrer"
                         className="inline-flex min-h-11 items-center gap-1 text-xs text-muted-foreground hover:text-foreground md:mouse:min-h-0">
                        Stripe <ExternalLink className="h-3 w-3 shrink-0" />
                      </a>
                    )}
                    {r.invoice_pdf && (
                      <a href={r.invoice_pdf} target="_blank" rel="noreferrer"
                         className="inline-flex min-h-11 items-center gap-1 text-xs text-muted-foreground hover:text-foreground md:mouse:min-h-0">
                        PDF <FileDown className="h-3 w-3 shrink-0" />
                      </a>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </CardContent></Card>
  );
}

/**
 * ── WHY THE TOGGLE NOW OPENS A DIALOG ──────────────────────────────────────
 *
 * `platform_org_feature_flags.justification` has existed since the table was
 * created, `setTenantFeatureFlag` accepts it, and `listTenantFeatureFlags`
 * returns it on every row. Nothing ever sent one and nothing ever showed one,
 * so the column was NULL for every override and the record of why one tenant
 * deviates from the platform default lived in whoever's memory.
 *
 * The old toggle also said nothing at all on success — a per-tenant capability
 * change with no toast and no confirmation, one click away.
 */
function FlagsTab({ orgId, tenantName }: { orgId: string; tenantName: string }) {
  const qc = useQueryClient();
  const listFn = useServerFn(listTenantFeatureFlags);
  const setFn = useServerFn(setTenantFeatureFlag);
  const q = useQuery({
    queryKey: ["platform", "tenant", orgId, "flags"],
    queryFn: () => listFn({ data: { organization_id: orgId } }),
  });
  const setM = useMutation({
    mutationFn: (input: {
      flag: TenantFlagRow;
      value: boolean | null;
      justification?: string | null;
    }) =>
      setFn({
        data: {
          organization_id: orgId,
          key: input.flag.key,
          value: input.value,
          justification: input.justification ?? null,
        },
      }),
    onSuccess: (_r, v) => {
      toast.success(
        v.value === null
          ? `${v.flag.label} override cleared for ${tenantName} — back to the platform default (${v.flag.default_value ? "on" : "off"})`
          : `${v.flag.label} is now ${v.value ? "on" : "off"} for ${tenantName}`,
      );
      setPending(null);
      qc.invalidateQueries({ queryKey: ["platform", "tenant", orgId, "flags"] });
    },
    onError: (e) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  // The flag an admin has asked to override, and the value they asked for.
  const [pending, setPending] = useState<{ flag: TenantFlagRow; value: boolean } | null>(null);
  const [justification, setJustification] = useState("");
  const { confirm, dialog: confirmDialog } = useConfirmDialog();

  const rows: TenantFlagRow[] = q.data?.rows ?? [];

  return (
    <Card><CardContent className="pt-(--card-pad)">
      {confirmDialog}
      {q.isLoading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="text-sm text-muted-foreground">
          No feature flags have been defined yet.
        </div>
      ) : (
        <ul className="divide-y">
          {rows.map((f) => (
            <FlagRow
              key={f.key}
              f={f}
              busy={setM.isPending}
              onRequest={(v) => {
                setJustification(f.justification ?? "");
                setPending({ flag: f, value: v });
              }}
              onReset={async () => {
                if (
                  await confirm({
                    title: `Clear the ${f.label} override for ${tenantName}?`,
                    description: `${tenantName} goes back to the platform default for this flag, which is ${f.default_value ? "on" : "off"}. The feature is currently ${f.effective ? "on" : "off"} for them${f.justification ? `, because: "${f.justification}"` : ""}.`,
                    confirmLabel: "Clear override",
                  })
                )
                  setM.mutate({ flag: f, value: null });
              }}
            />
          ))}
        </ul>
      )}

      <Dialog open={!!pending} onOpenChange={(o) => { if (!o) setPending(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              Turn {pending?.flag.label} {pending?.value ? "on" : "off"} for {tenantName}?
            </DialogTitle>
            <DialogDescription>
              This overrides the platform default of{" "}
              {pending?.flag.default_value ? "on" : "off"} for this one tenant, and takes effect
              for everybody in {tenantName} immediately.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor="flag-justification">Why (optional, kept with the override)</Label>
            <Textarea
              id="flag-justification"
              rows={3}
              value={justification}
              onChange={(e) => setJustification(e.target.value)}
              placeholder="e.g. enterprise pilot, agreed with the owner on 12 Aug"
            />
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPending(null)} disabled={setM.isPending}>
              Cancel
            </Button>
            <Button
              disabled={setM.isPending}
              onClick={() =>
                pending &&
                setM.mutate({
                  flag: pending.flag,
                  value: pending.value,
                  justification: justification.trim() || null,
                })
              }
            >
              {setM.isPending ? "Saving…" : `Turn ${pending?.value ? "on" : "off"}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </CardContent></Card>
  );
}

function FlagRow({
  f, busy, onRequest, onReset,
}: {
  f: TenantFlagRow;
  busy: boolean;
  onRequest: (value: boolean) => void;
  onReset: () => void;
}) {
  const overridden = f.override_value !== null;
  return (
    <li className="flex items-center justify-between gap-4 py-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{f.label}</span>
          <code className="text-xs text-muted-foreground">{f.key}</code>
          {overridden && <Badge variant="secondary" className="text-3xs">override</Badge>}
        </div>
        {f.description && <div className="text-xs text-muted-foreground">{f.description}</div>}
        <div className="mt-1 text-xs text-muted-foreground">
          Default: {f.default_value ? "on" : "off"} · Effective: <span className="font-medium">{f.effective ? "on" : "off"}</span>
        </div>
        {f.justification && (
          <div className="mt-1 break-words text-xs italic text-muted-foreground">
            Why: {f.justification}
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {/* A 20px switch is under the touch floor, so the 44px box goes around
            it rather than into ui/switch.tsx — the ui/dialog.tsx pattern. */}
        <label
          htmlFor={`flag-${f.key}`}
          className="flex min-h-11 min-w-11 cursor-pointer items-center justify-center"
        >
          <Switch
            id={`flag-${f.key}`}
            disabled={busy}
            checked={f.effective}
            onCheckedChange={(v) => onRequest(v)}
          />
        </label>
        {overridden && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={onReset}>Reset</Button>
        )}
      </div>
    </li>
  );
}

function NotesTab({ orgId }: { orgId: string }) {
  const qc = useQueryClient();
  const listFn = useServerFn(listTenantNotes);
  const addFn = useServerFn(addTenantNote);
  const delFn = useServerFn(deleteTenantNote);
  const q = useQuery({
    queryKey: ["platform", "tenant", orgId, "notes"],
    queryFn: () => listFn({ data: { organization_id: orgId } }),
  });
  const [body, setBody] = useState("");
  const [kind, setKind] = useState<"note" | "call" | "email" | "incident">("note");

  const { confirm, dialog: confirmDialog } = useConfirmDialog();

  const addM = useMutation({
    mutationFn: () => addFn({ data: { organization_id: orgId, body, kind } }),
    onSuccess: () => {
      toast.success("Note added");
      setBody("");
      qc.invalidateQueries({ queryKey: ["platform", "tenant", orgId, "notes"] });
    },
    onError: (e) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });
  // Deleting a note is irreversible and used to happen on a single unguarded
  // click of a bare trash icon, saying nothing either way.
  const delM = useMutation({
    mutationFn: (note_id: string) => delFn({ data: { note_id } }),
    onSuccess: () => {
      toast.success("Note deleted");
      qc.invalidateQueries({ queryKey: ["platform", "tenant", orgId, "notes"] });
    },
    onError: (e) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  const rows: TenantNote[] = q.data?.rows ?? [];
  return (
    <div className="space-y-4">
      {confirmDialog}
      <Card>
        <CardContent className="space-y-3 pt-(--card-pad)">
          <div className="flex items-center gap-2">
            <Label>Kind</Label>
            <select value={kind} onChange={(e) => setKind(e.target.value as any)}
              className="rounded-md border bg-background px-2 py-1 text-sm">
              <option value="note">Note</option>
              <option value="call">Call</option>
              <option value="email">Email</option>
              <option value="incident">Incident</option>
            </select>
          </div>
          <Textarea placeholder="Add an internal support note…" value={body}
            onChange={(e) => setBody(e.target.value)} rows={3} />
          <div className="flex justify-end">
            <Button size="sm" disabled={!body.trim() || addM.isPending} onClick={() => addM.mutate()}>Add note</Button>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="pt-(--card-pad)">
          {q.isLoading ? (
            <div className="text-sm text-muted-foreground">Loading…</div>
          ) : rows.length === 0 ? (
            <div className="text-sm text-muted-foreground">No notes yet.</div>
          ) : (
            <ul className="divide-y">
              {rows.map((n) => (
                <li key={n.id} className="py-3">
                  <div className="flex items-center justify-between gap-2">
                    {/* Without `min-w-0` this wrapper is as wide as the author's
                        email address, which pushes the Delete button off the
                        right of a phone — the control is not merely cramped, it
                        is unreachable. `break-words` then lets the address
                        itself break once the box is narrower than it.

                        MEASURED 2026-08-19: the wrapper had `min-w-0` and the
                        SPAN did not, and the span is itself a flex item — so it
                        kept its own min-content width, 325px of
                        platform.operations.oncall@houndstack.com, and scrolled
                        the page to 465px in a 360px viewport. `break-words` is
                        `overflow-wrap: break-word`, which does NOT reduce
                        min-content size; it only breaks a word once the box is
                        already narrow. So the box has to be allowed to get
                        narrow first, at every level, not just the outermost. */}
                    <div className="flex min-w-0 items-center gap-2">
                      <Badge variant="outline">{n.kind}</Badge>
                      <span className="min-w-0 break-words text-xs text-muted-foreground">
                        {n.author_email ?? n.author_user_id?.slice(0, 8) ?? "system"} · {fmtDate(n.created_at)}
                      </span>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label="Delete note"
                      disabled={delM.isPending}
                      onClick={async () => {
                        if (
                          await confirm({
                            title: "Delete this support note?",
                            description: `The ${n.kind} note from ${n.author_email ?? "system"} on ${fmtDate(n.created_at)} is removed for good — support notes are not versioned and there is no undo.`,
                            destructive: true,
                            confirmLabel: "Delete note",
                          })
                        )
                          delM.mutate(n.id);
                      }}
                    >
                      <Trash2 className="h-4 w-4 shrink-0" />
                    </Button>
                  </div>
                  <div className="mt-1 whitespace-pre-wrap text-sm">{n.body}</div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function AuditTab({ orgId }: { orgId: string }) {
  const fn = useServerFn(listTenantAudit);
  const q = useQuery({
    queryKey: ["platform", "tenant", orgId, "audit"],
    queryFn: () => fn({ data: { organization_id: orgId } }),
  });
  const rows: TenantAuditRow[] = q.data?.rows ?? [];
  return (
    <Card><CardContent className="pt-(--card-pad)">
      {q.isLoading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="text-sm text-muted-foreground">No admin actions on this tenant yet.</div>
      ) : (
        <ul className="divide-y">
          {rows.map((r) => (
            <li key={r.id} className="py-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  {/* humanizeAuditAction has existed since the H2 finding and
                      had no caller: this log read `soft_delete_tenant`. */}
                  <Badge variant="outline">{humanizeAuditAction(r.action)}</Badge>
                  <span className="min-w-0 break-words text-xs text-muted-foreground">
                    by {auditActorLabel(r)}
                  </span>
                </div>
                <span className="text-xs text-muted-foreground">{fmtDate(r.created_at)}</span>
              </div>
              <AuditEvidence before={r.before_json} after={r.after_json} />
            </li>
          ))}
        </ul>
      )}
    </CardContent></Card>
  );
}

/**
 * ── THE EVIDENCE THE AUDIT TAB WAS DROPPING ────────────────────────────────
 *
 * `listTenantAudit` has selected `before_json` and `after_json` since it was
 * written, and `TenantAuditRow` has carried them. The tab rendered the action
 * name, the actor and the timestamp — so it could tell you a tenant was
 * suspended and not what changed, which is the only question anybody opens an
 * audit log to answer.
 *
 * Three things this is careful about, all of them things the data does:
 *
 *   Absent is not empty.  Most rows in production have no `before_json` at
 *     all. "There was no before state" and "the before state was `{}`" are
 *     different facts — one is a create, the other is a change from nothing to
 *     something — and they get different headings, never the same empty list.
 *   Unchanged keys are dropped.  `update_addon_status` files five keys and
 *     moves one of them; the other four are noise that hides the answer. The
 *     count is kept, so "nothing changed" can still be said out loud.
 *   Values are arbitrary JSON.  `send_announcement_emails` files
 *     `{ processed, summary: [ … ] }`. Nesting is walked to the leaves and
 *     named by path, so a change three levels down is a line rather than two
 *     unreadable blobs side by side.
 *
 * Everything here is rendered as TEXT. Audit rows carry user-supplied strings —
 * organization names, suspension reasons, promo codes — and this is a screen
 * platform admins read about tenants they do not control.
 *
 * At 360px: no table and no side-by-side columns. A change is a stacked block —
 * path, then old value, arrow, new value — that wraps, and every value gets
 * `break-all` because a Stripe id or a UUID has no space to break at and would
 * otherwise set the width of the page.
 */
const AUDIT_ROWS_COLLAPSED = 6;

function AuditEvidence({ before, after }: { before: unknown; after: unknown }) {
  const diff = useMemo(() => diffAuditJson(before, after), [before, after]);
  const [expanded, setExpanded] = useState(false);

  if (diff.shape === "neither") {
    return (
      <p className="mt-1 text-xs italic text-muted-foreground">
        No before/after detail was recorded for this action.
      </p>
    );
  }
  if (diff.rows.length === 0) {
    // Reached only with `shape: "both"` — both sides recorded, nothing moved.
    // Deliberately worded apart from the line above it.
    return (
      <p className="mt-1 text-xs italic text-muted-foreground">
        {diff.unchanged === 0
          ? "Before and after were both recorded, and both were empty."
          : `No field changed — all ${diff.unchanged} recorded field${diff.unchanged === 1 ? "" : "s"} were identical.`}
      </p>
    );
  }

  const heading =
    diff.shape === "after-only"
      ? "Recorded — this action had no before state"
      : diff.shape === "before-only"
        ? "Recorded before state — no after state was filed"
        : `${diff.rows.length} change${diff.rows.length === 1 ? "" : "s"}${diff.unchanged ? ` · ${diff.unchanged} field${diff.unchanged === 1 ? "" : "s"} unchanged` : ""}`;

  const visible = expanded ? diff.rows : diff.rows.slice(0, AUDIT_ROWS_COLLAPSED);

  return (
    <div className="mt-2 min-w-0 rounded-md border bg-muted/30 px-3 py-2">
      <div className="text-2xs uppercase tracking-wide text-muted-foreground">{heading}</div>
      <ul className="mt-1 min-w-0 divide-y divide-border/50">
        {visible.map((row) => (
          <li key={row.path} className="min-w-0 py-1.5">
            <div className="break-all font-mono text-2xs text-muted-foreground">
              {row.path || "(value)"}
            </div>
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
              {row.before !== null && (
                <span className="break-all font-mono text-xs text-muted-foreground line-through">
                  {row.before}
                </span>
              )}
              {row.before !== null && row.after !== null && (
                <>
                  <span className="sr-only">changed to</span>
                  <span aria-hidden="true" className="text-xs text-muted-foreground">
                    →
                  </span>
                </>
              )}
              {row.after !== null ? (
                <span className="break-all font-mono text-xs font-medium">{row.after}</span>
              ) : (
                <span className="text-xs italic text-muted-foreground">removed</span>
              )}
            </div>
          </li>
        ))}
      </ul>
      {diff.rows.length > AUDIT_ROWS_COLLAPSED && (
        // A `min-h-11` box around the label rather than a bare text link: this
        // is the control that reveals the rest of the evidence and it has to be
        // hittable with a thumb.
        <Button
          variant="ghost"
          size="sm"
          className="mt-1 min-h-11 px-2 text-xs text-muted-foreground"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "Show fewer" : `Show all ${diff.rows.length} changes`}
        </Button>
      )}
      {diff.truncated && (
        <p className="mt-1 text-2xs italic text-muted-foreground">
          This record is deeper or larger than the log shows — some nested values are not listed.
        </p>
      )}
    </div>
  );
}
