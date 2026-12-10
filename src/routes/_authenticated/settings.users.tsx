import { useSingleFlight } from "@/lib/single-flight";
import { inviteTimingLine } from "@/lib/invite-dates";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { lookupAddressPoint } from "@/lib/geocode.functions";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Fragment, useEffect, useRef, useState } from "react";
import { SettingsLoadError, SettingsOwnerOnly } from "@/components/settings/SettingsLoadGate";
import {
  listOrgUsers,
  changeUserRole,
  setStaffActive,
  setStaffRouting,
  listStaffAddresses,
  setStaffAddresses,
  createOrgInvite,
  listOrgInvites,
  revokeOrgInvite,
  resendOrgInvite,
  ROLES_A_CALLER_MAY_GRANT,
} from "@/lib/users.functions";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AddressAutocomplete } from "@/components/AddressAutocomplete";
import { ROUTE_START_BLANK_HINT } from "@/lib/route-endpoints";
import { StaffSkills } from "@/components/settings/StaffSkills";
import {
  RouteEndLabelText,
  RouteStartLabelText,
  useRouteEndPlaceholder,
} from "@/components/settings/RouteEndLabel";
import { WalkerDogCap } from "@/components/settings/WalkerDogCap";
import { toast } from "sonner";
import { readableError } from "@/lib/readable-error";
import i18n from "@/lib/i18n";
import { useMyRole, usePermissions } from "@/hooks/useMyRole";
import { useRoleLabel } from "@/components/CommercialOnly";
import { MapPin, ChevronDown, ChevronRight } from "lucide-react";
import { titleHead } from "@/lib/page-title";
import {
  INVITEE_NAME_MAX,
  inviteFormHelp,
  inviteSendToast,
  replaceInviteQuestion,
  staffActiveCopy,
} from "@/lib/invite-copy";
import { withSentInvite } from "@/lib/invite-list-cache";
import { InviteLinkCard, type SentInvite } from "@/components/settings/InviteLinkCard";
import { useConfirmDialog } from "@/components/ConfirmDialog";
import { toastServerError } from "@/lib/server-outcome";
import { ConfirmButton } from "@/components/ConfirmButton";
import {
  SIGNED_OUT_MESSAGE,
  forgetDraft,
  isSignedOutError,
  keepDraft,
  readDraft,
  returnHereAfterSignIn,
} from "@/lib/signed-out";
import { invalidateOnboardingStatus } from "@/hooks/useOnboardingStatus";
import { Skeleton } from "@/components/ui/skeleton";
import { prefetchUsersPage } from "@/lib/settings-prefetch";
import { leftLabel, type LeftTeammate } from "@/lib/team-left";

const USERS_PAGE = "/settings/users";
type AddressDraft = { start: string; end: string };
const addressDraftKey = (staffId: string) => `staff-addresses:${staffId}`;

/** R2-19 (#659): a save with the session gone says so, offers the way back,
 *  and comes back to this page after sign-in. Anything else is shown as the
 *  error it is. Returns true when it was the signed-out case. */
function useSignedOutToast() {
  const navigate = useNavigate();
  return (e: unknown): boolean => {
    if (!isSignedOutError(e)) return false;
    returnHereAfterSignIn(USERS_PAGE);
    toast.error(SIGNED_OUT_MESSAGE, {
      duration: Infinity,
      action: { label: "Sign in", onClick: () => navigate({ to: "/auth" }) },
    });
    return true;
  };
}

export const Route = createFileRoute("/_authenticated/settings/users")({
  head: () => titleHead("Users & roles", "Settings"),
  // #786: the page's reads start with the navigation (or the hover before
  // it), not after its chunk has loaded and mounted. Nothing is awaited.
  // See lib/settings-prefetch.ts.
  loader: ({ context }) => {
    prefetchUsersPage(context.queryClient, context.organization?.role);
  },
  component: UsersPage,
});

/** Every role this page can assign, in the order it offers them. Only the
 *  values live here — the words come from humanizeRole, the same helper the
 *  read-only badge two lines away from the picker already used. The picker
 *  having its own copy meant one cell of one table could show a role spelled
 *  two ways depending on whether you were allowed to change it.
 *
 *  `INVITE_ROLES` is a subset, not a second list: `users.functions.ts` refuses
 *  an invite for `owner` (inviteRoleEnum), so offering it here would be a form
 *  that fails on submit. */
const ROLES = ["owner", "office_manager", "dispatcher", "tech"] as const;
const INVITE_ROLES = ["tech", "dispatcher", "office_manager"] as const;

async function geocode(q: string): Promise<{ lat: number; lng: number } | null> {
  // Through the server rather than straight at Nominatim: the throttle, the
  // User-Agent their policy asks for, and one origin IP instead of every
  // tenant's. See src/lib/geocode.functions.ts.
  const query = q.trim();
  if (query.length < 3) return null;
  try {
    const { geo } = await lookupAddressPoint({ data: { query } });
    return geo ? { lat: geo.latitude, lng: geo.longitude } : null;
  } catch {
    return null;
  }
}

function UsersPage() {
  const roleLabel = useRoleLabel();
  const qc = useQueryClient();
  const { role: myRole } = useMyRole();
  const { can } = usePermissions();
  const canEdit = myRole === "owner";
  const { confirm: confirmStaff, dialog: staffDialog } = useConfirmDialog();
  // D7 as changed 2026-11-10 (#659): an office manager changes roles and turns
  // people on or off too, but never the owner's row, and offers only the roles
  // at or below their own. Since #863 that is the manage_users permission as
  // the owner configured it, so a dispatcher the owner trusts with the team
  // sees the controls too. The server and the database refuse the same.
  const canManageStaff = myRole === "owner" || can("manage_users");
  const grantableRoles = ROLES.filter((r) =>
    (ROLES_A_CALLER_MAY_GRANT[myRole ?? ""] ?? []).includes(r),
  );

  const listFn = useServerFn(listOrgUsers);
  const changeFn = useServerFn(changeUserRole);
  const activeFn = useServerFn(setStaffActive);
  const addrFn = useServerFn(listStaffAddresses);

  const usersQ = useQuery({ queryKey: ["org-users"], queryFn: () => listFn() });
  const { data } = usersQ;
  const { data: staffData } = useQuery({ queryKey: ["staff-addresses"], queryFn: () => addrFn() });
  const staffById = new Map<string, any>((staffData?.staff ?? []).map((s: any) => [s.id, s]));

  const signedOut = useSignedOutToast();

  // #938: who left, and whether an invitation back is already out.
  const leftUsers: LeftTeammate[] = (data as { left?: LeftTeammate[] } | undefined)?.left ?? [];
  const invitesFn = useServerFn(listOrgInvites);
  const invitesQ = useQuery({
    queryKey: ["org-invites"],
    queryFn: () => invitesFn(),
    enabled: canEdit && leftUsers.length > 0,
  });
  type InviteRow = { email: string; status: string };
  const pendingFor = (email: string | null) =>
    !!email &&
    ((invitesQ.data as { invites?: InviteRow[] } | undefined)?.invites ?? []).some(
      (i) => i.status === "pending" && i.email.toLowerCase() === email.toLowerCase(),
    );
  const [prefill, setPrefill] = useState<InvitePrefill | null>(null);

  const changeRole = useMutation({
    mutationFn: (v: { userId: string; role: any }) => changeFn({ data: v }),
    onSuccess: () => {
      toast.success("Role updated");
      qc.invalidateQueries({ queryKey: ["org-users"] });
    },
    onError: (e: any) => {
      if (!signedOut(e)) toast.error(readableError(e, i18n.t("common.notSaved")));
    },
  });

  const toggleActive = useMutation({
    mutationFn: (v: { staffId: string; active: boolean; name: string | null }) =>
      activeFn({ data: { staffId: v.staffId, active: v.active } }),
    onSuccess: (r: any, v) => {
      toast.success(staffActiveCopy(v.name, v.active).toast);
      // THE SEAT COUNT JUST CHANGED, AND THE BILLING SIDE MAY NOT HAVE.
      //
      // The staff row is written by the RPC above and is correct either way;
      // reconciling the Stripe seat-overage quantity is deliberately
      // best-effort so a Stripe outage cannot stop somebody deactivating an
      // employee. What it must not be is invisible.
      //
      // Nothing reconciles seats on a schedule. The only healing is the next
      // toggle, the next invite accepted, or somebody opening Billing, so a
      // failure here can sit for as long as none of those happens. The
      // direction that hurts is deactivating an employee and going on charging
      // for the seat, which is why this is a warning rather than a line in the
      // success toast.
      //
      // `skipped` is not a failure: no live subscription, not a per-employee
      // plan, or no Stripe key. Those are ordinary and say nothing.
      if (r?.seats?.state === "failed" || r?.seats?.state === "unknown") {
        toast.warning(
          "The billing seat count was not updated. Open Billing to reconcile it, or your next invoice may not match your team.",
          { duration: 12000 },
        );
      }
      qc.invalidateQueries({ queryKey: ["org-users"] });
    },
    onError: (e: any) => {
      if (!signedOut(e)) toast.error(readableError(e, i18n.t("common.notSaved")));
    },
  });

  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // A row whose address draft was kept through a sign-in opens again, so the
  // kept text is on screen rather than behind a chevron.
  const staffIds = (data?.users ?? []).map((u: any) => u.staff_id).filter(Boolean) as string[];
  const withDraft = staffIds.filter((id) => readDraft<AddressDraft>(addressDraftKey(id)));
  const [reopened, setReopened] = useState(false);
  useEffect(() => {
    if (reopened || withDraft.length === 0) return;
    setReopened(true);
    setExpanded((prev) => new Set([...prev, ...withDraft]));
  }, [reopened, withDraft]);
  const toggleExpand = (id: string) => {
    const next = new Set(expanded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setExpanded(next);
  };

  return (
    <div className="space-y-6">
      {staffDialog}
      <div>
        <h2 className="text-lg font-semibold">Users & roles</h2>
        {/* One name for one idea. This used to say "appears on routes", "field
            worker" and "show up in routing" in a single sentence, for the same
            flag — while the control itself was labelled "Field technician". The
            server's own error now points people here by the words on the
            checkbox, so those words have to match. */}
        {/* Only the owner sees the controls, so only the owner is told they
            are here (#439): an office manager read "Change roles,
            deactivate people" over a list with neither. */}
        <p className="text-sm text-muted-foreground">
          {canEdit
            ? "Change roles, deactivate people, and choose who runs routes. "
            : canManageStaff
              ? "Change roles and deactivate people. Only the owner can change the owner's role or access. "
              : "Who is on the team and what each person can do. Only the owner or an office manager can change roles. "}
          Only people who run routes appear on the dispatch board, can be assigned visits, or show
          up in tech reports.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Team</CardTitle>
        </CardHeader>
        <CardContent>
          {/* A failed load used to draw the empty table and "No team members
              yet.", which reads as a team that has been deleted (#945). The
              role pickers in it save on change, so they wait for the list. */}
          {myRole === "tech" ? (
            <SettingsOwnerOnly what="the team" />
          ) : !data ? (
            usersQ.isError ? (
              <SettingsLoadError
                what="team"
                onRetry={() => usersQ.refetch()}
                retrying={usersQ.isFetching}
              />
            ) : (
              <div className="space-y-2" aria-busy="true" role="status">
                <span className="sr-only">Loading the team</span>
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            )
          ) : (
            // Below md each row is a block, not a table row: the role picker
            // and Deactivate were in columns four to six of a 540px table, so
            // on a 402px iPhone they sat off the right edge behind a sideways
            // scroll nobody would guess was there (measured 2026-10-03). The
            // same cells reflow; nothing is rendered twice.
            <div className="relative overflow-x-auto">
              <table className="w-full text-sm md:min-w-[540px] max-md:block">
                <thead className="text-left text-xs uppercase text-muted-foreground max-md:hidden">
                  <tr>
                    <th className="pb-2 w-6"></th>
                    <th className="pb-2">Name</th>
                    <th className="pb-2">Email</th>
                    <th className="pb-2">Role</th>
                    <th className="pb-2">Status</th>
                    <th className="pb-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y max-md:block">
                  {(data?.users ?? []).map((u: any) => {
                    const isOpen = u.staff_id && expanded.has(u.staff_id);
                    const staff = u.staff_id ? staffById.get(u.staff_id) : null;
                    // Routing state, shown for EVERY active person with a staff
                    // record — not only for deliberate overrides.
                    //
                    // It used to render a badge only when someone had been
                    // explicitly flagged in or out, on the reasoning that a role
                    // default is not worth announcing. The effect was that the
                    // most common case of all — an ordinary tech who does run
                    // routes — displayed nothing whatsoever, so the column could
                    // not answer the one question it exists to answer. Reading
                    // it, you could not tell "runs routes" from "no staff record
                    // at all"; both were blank.
                    const runsRoutes = Boolean(staff?.is_field_tech);
                    const offToday = runsRoutes && !staff?.routing_available;
                    // Nobody but an owner changes or turns off an owner.
                    const canManageRow = canManageStaff && (myRole === "owner" || u.role !== "owner");
                    return (
                      <Fragment key={u.user_id}>
                        <tr key={u.user_id} className="max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-2 max-md:gap-y-2 max-md:py-3">
                          <td className="py-3 max-md:py-0">
                            {u.staff_id ? (
                              <button
                                onClick={() => toggleExpand(u.staff_id)}
                                // MEASURED 2026-08-19: 16.0px — a bare glyph with
                                // no box at all, x7 rows.
                                className="text-muted-foreground hover:text-foreground max-md:inline-flex touch:min-h-11 touch:min-w-11 max-md:items-center max-md:justify-center"
                              >
                                {isOpen ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
                              </button>
                            ) : null}
                          </td>
                          <td className="py-3 font-medium max-md:min-w-0 max-md:flex-1 max-md:py-0">{u.display_name ?? "-"}</td>
                          <td className="py-3 text-muted-foreground max-md:basis-full max-md:break-all max-md:py-0">{u.email}</td>
                          <td className="py-3 max-md:py-0">
                            {canManageRow ? (
                              <Select
                                value={u.role}
                                onValueChange={(v) => changeRole.mutate({ userId: u.user_id, role: v })}
                              >
                                <SelectTrigger className="w-44" aria-label={`Role for ${u.display_name ?? u.email}`}><SelectValue /></SelectTrigger>
                                <SelectContent>
                                  {grantableRoles.map((r) => (
                                    <SelectItem key={r} value={r}>
                                      {roleLabel(r)}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            ) : (
                              <Badge variant="secondary">{roleLabel(u.role)}</Badge>
                            )}
                          </td>
                          <td className="py-3 max-md:py-0">
                            {u.active ? <Badge>Active</Badge> : <Badge variant="outline">Inactive</Badge>}
                            {/* Surface routing eligibility in the row (punch
                                list #12 / G8) — the controls live in the expander,
                                but their state shouldn't hide there. */}
                            {u.active && staff && (
                              offToday ? (
                                <Badge variant="outline" className="ml-1.5 border-amber-400 text-amber-700">
                                  Away today
                                </Badge>
                              ) : runsRoutes ? (
                                <Badge variant="outline" className="ml-1.5 border-emerald-400 text-emerald-700">
                                  Runs routes
                                </Badge>
                              ) : (
                                <Badge variant="outline" className="ml-1.5 text-muted-foreground">
                                  Office only
                                </Badge>
                              )
                            )}
                          </td>
                          <td className="py-3 text-right max-md:basis-full max-md:py-0 max-md:text-left">
                            {u.staff_id && (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="mr-1 text-xs"
                                onClick={() => toggleExpand(u.staff_id)}
                              >
                                Routing &amp; addresses
                              </Button>
                            )}
                            {canManageRow && u.staff_id && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={toggleActive.isPending}
                                onClick={async () => {
                                  const name = u.display_name ?? u.email ?? null;
                                  const copy = staffActiveCopy(name, !u.active);
                                  if (copy.confirm && !(await confirmStaff({ ...copy.confirm, destructive: true }))) return;
                                  toggleActive.mutate({ staffId: u.staff_id, active: !u.active, name });
                                }}
                              >
                                {u.active ? "Deactivate" : "Reactivate"}
                              </Button>
                            )}
                          </td>
                        </tr>
                        {isOpen && staff && (
                          <tr key={u.user_id + "-addr"} className="bg-muted/20 max-md:block">
                            <td colSpan={6} className="p-4 max-md:block max-md:px-0">
                              <StaffAddressEditor staff={staff} canEdit={canEdit} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                  {/* People who left (#938): chose "Leave and start my own"
                      after being turned off. Their membership is gone, so
                      list_org_users no longer returns them; their staff row
                      and its history stay, and an invitation back turns that
                      same row on again. Listed rather than vanishing, with
                      the date, and the way back is one tap. */}
                  {leftUsers.map((u) => {
                    const invited = pendingFor(u.email);
                    return (
                      <tr
                        key={`left-${u.user_id}`}
                        data-left-teammate={u.user_id}
                        className="text-muted-foreground max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-2 max-md:gap-y-2 max-md:py-3"
                      >
                        <td className="py-3 max-md:hidden" />
                        <td className="py-3 font-medium max-md:min-w-0 max-md:flex-1 max-md:py-0">
                          {u.display_name ?? "-"}
                        </td>
                        <td className="py-3 max-md:basis-full max-md:break-all max-md:py-0">
                          {u.email ?? "-"}
                        </td>
                        <td className="py-3 max-md:py-0">
                          {u.role ? <Badge variant="secondary">{roleLabel(u.role)}</Badge> : null}
                        </td>
                        <td className="py-3 max-md:py-0">
                          <Badge variant="outline" className="whitespace-nowrap">
                            {leftLabel(u.left_at)}
                          </Badge>
                          {invited && (
                            <Badge variant="outline" className="ml-1.5 border-sky-400 text-sky-700">
                              Invited back
                            </Badge>
                          )}
                        </td>
                        <td className="py-3 text-right max-md:basis-full max-md:py-0 max-md:text-left">
                          {canEdit && u.email && !invited && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                setPrefill({
                                  email: u.email as string,
                                  role: u.role,
                                  at: Date.now(),
                                })
                              }
                            >
                              Invite again
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {(data?.users ?? []).length === 0 && leftUsers.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-muted-foreground">
                        No team members yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {canEdit && <InvitePanel prefill={prefill} />}
    </div>
  );
}

// Finding #40: real invite flow — email + pre-assigned role, pending list with
// revoke, and auto-assignment on the invitee's first sign-in.
/** "Invite again" on a teammate who left (#938) fills the invite form with
 *  their address and former role. Sending stays the owner's tap: the form is
 *  where the replace question, the team-size cap and the link all already
 *  live. `at` makes a second tap on the same person fill the form again. */
type InvitePrefill = { email: string; role: string | null; at: number };

function InvitePanel({ prefill }: { prefill?: InvitePrefill | null }) {
  const roleLabel = useRoleLabel();
  const qc = useQueryClient();
  const signedOut = useSignedOutToast();
  const createFn = useServerFn(createOrgInvite);
  const listFn = useServerFn(listOrgInvites);
  const revokeFn = useServerFn(revokeOrgInvite);
  const resendFn = useServerFn(resendOrgInvite);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<"office_manager" | "dispatcher" | "tech">("tech");
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  // The invite just sent, with its link, kept on the form (#775).
  const [sent, setSent] = useState<SentInvite | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!prefill) return;
    setEmail(prefill.email);
    setName("");
    if ((INVITE_ROLES as readonly string[]).includes(prefill.role ?? "")) {
      setRole(prefill.role as (typeof INVITE_ROLES)[number]);
    }
    formRef.current?.scrollIntoView({ block: "center" });
    emailRef.current?.focus({ preventScroll: true });
  }, [prefill]);

  const invitesQ = useQuery({ queryKey: ["org-invites"], queryFn: () => listFn() });
  const invites: any[] = (invitesQ.data as any)?.invites ?? [];

  // Say what happened. The email is best-effort; the link always works.
  const copyLink = (link: string | null | undefined) => {
    if (!link) return;
    navigator.clipboard.writeText(link).then(
      () => toast.success("Invite link copied"),
      () => toast.error(`Couldn't copy. The link is ${link}`),
    );
  };
  const reportSend = (
    to: string,
    r: { emailSent?: boolean; link?: string },
    action: "created" | "resent",
    id?: string,
  ) => {
    const said = inviteSendToast(action, to, r.emailSent);
    // Copy link on the toast whether or not the email went out (#775), and
    // on the form under it, which outlasts the toast.
    const copy = r.link ? { label: "Copy link", onClick: () => copyLink(r.link) } : undefined;
    if (said.tone === "success") {
      toast.success(said.message, { action: copy });
    } else {
      toast.warning(said.message, { duration: 15000, action: copy });
    }
    setSent(r.link ? { id, email: to, link: r.link, emailSent: r.emailSent, action } : null);
  };
  // R2-32: the server refuses your own address and anyone already on the
  // team (a toast, in its words), resends a pending invite under the same
  // role, and asks before replacing one under a different role.
  const createMut = useMutation({
    mutationFn: async () => {
      const to = email.trim();
      const invitee = { email: to, role, name: name.trim() || undefined };
      const first = await createFn({ data: invitee });
      if (!("replaceQuestion" in first) || !first.replaceQuestion) return first;
      const q = first.replaceQuestion;
      const ask = replaceInviteQuestion(q.email, q.currentRole, q.role);
      const yes = await confirm({
        title: ask.title,
        description: ask.description,
        confirmLabel: ask.confirmLabel,
        cancelLabel: ask.cancelLabel,
      });
      if (!yes) return null;
      return createFn({ data: { ...invitee, replace: true } });
    },
    onSuccess: (r) => {
      if (!r || "replaceQuestion" in r) return;
      reportSend(email.trim(), r, r.resent ? "resent" : "created", r.id);
      // The row appears now; the refetch below reconciles it (#1271).
      if (r.id) {
        const sentAt = new Date();
        qc.setQueryData(["org-invites"], (old: Parameters<typeof withSentInvite>[0]) =>
          withSentInvite(old, {
            id: r.id,
            email: email.trim().toLowerCase(),
            role,
            status: "pending",
            created_at: sentAt.toISOString(),
            expires_at: new Date(sentAt.getTime() + 14 * 86_400_000).toISOString(),
            accepted_at: null,
            invitee_name: name.trim() || null,
            link: r.link ?? null,
          }),
        );
      }
      setEmail("");
      setName("");
      void invalidateOnboardingStatus(qc);
      qc.invalidateQueries({ queryKey: ["org-invites"] });
    },
    // The typed address survives either way: setEmail("") runs on success only.
    onError: (e) => {
      if (!signedOut(e)) toastServerError(e, { fallback: "Couldn't send the invite. Try again." });
    },
  });
  const fireInvite = useSingleFlight(createMut.mutate);
  const revokeMut = useMutation({
    mutationFn: (id: string) => revokeFn({ data: { id } }),
    onSuccess: (_r, id) => {
      toast.success("Invite revoked");
      // A revoked link stops working; do not leave it on the form to copy.
      setSent((s) => (s?.id === id ? null : s));
      qc.invalidateQueries({ queryKey: ["org-invites"] });
    },
    onError: (e) => {
      if (!signedOut(e)) toast.error(readableError(e, i18n.t("common.notSaved")));
    },
  });
  const resendMut = useMutation({
    mutationFn: (id: string) => resendFn({ data: { id } }),
    onSuccess: (r, id) => {
      reportSend(invites.find((i) => i.id === id)?.email ?? "them", r, "resent", id);
      qc.invalidateQueries({ queryKey: ["org-invites"] });
    },
    onError: (e) => {
      if (!signedOut(e)) toast.error(readableError(e, i18n.t("common.notSaved")));
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Invite a teammate</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {confirmDialog}
        <form
          ref={formRef}
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => { e.preventDefault(); if (email.trim()) fireInvite(); }}
        >
          <div className="min-w-40 flex-1">
            <Label htmlFor="invite-name" className="text-xs">
              Name (optional)
            </Label>
            <Input
              id="invite-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={INVITEE_NAME_MAX}
              autoComplete="off"
            />
          </div>
          <div className="min-w-56 flex-1">
            <Label className="text-xs">Email</Label>
            <Input
              ref={emailRef}
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="teammate@example.com"
              required
            />
          </div>
          <div>
            <Label className="text-xs">Role</Label>
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as any)}
              // MEASURED 2026-08-19: 40.0px, four short.
              className="h-10 rounded-md border bg-background px-3 text-sm touch:min-h-11"
            >
              {INVITE_ROLES.map((r) => (
                <option key={r} value={r}>
                  {roleLabel(r)}
                </option>
              ))}
            </select>
          </div>
          <Button type="submit" disabled={createMut.isPending || !email.trim()}>
            {createMut.isPending ? "Sending…" : "Send invite"}
          </Button>
        </form>
        {sent && (
          <InviteLinkCard sent={sent} onCopy={copyLink} onDismiss={() => setSent(null)} />
        )}
        <p className="text-xs text-muted-foreground">
          {inviteFormHelp({
            pendingCount: invites.filter((i) => i.status === "pending").length,
            justSent: !!sent,
          })}
        </p>

        {invites.filter((i) => i.status === "pending").length > 0 && (
          <div>
            <div className="mb-1 text-xs font-medium uppercase text-muted-foreground">Pending invites</div>
            {/* Resend and Revoke are the only two things these rows are for, and
                an invited address is long enough to push both off the right of a
                phone. `min-w-0` lets the address side give way instead;
                `break-words` breaks the address once it is the widest thing
                left. */}
            <ul className="divide-y">
              {invites.filter((i) => i.status === "pending").map((i) => (
                <li key={i.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2 text-sm">
                  <span className="min-w-0 break-words">
                    {i.invitee_name && (
                      <>
                        <bdi>{i.invitee_name}</bdi> ·{" "}
                      </>
                    )}
                    {i.email} <span className="text-muted-foreground">· {roleLabel(i.role)}</span>
                    {inviteTimingLine(i.created_at, i.expires_at) && (
                      <span className="block text-xs text-muted-foreground">
                        {inviteTimingLine(i.created_at, i.expires_at)}
                      </span>
                    )}
                  </span>
                  <span className="flex shrink-0 items-center gap-3">
                    {/* The invite just sent has its Copy link on the card
                        above; this one returns when the card goes (#1030). */}
                    {i.link && sent?.id !== i.id && (
                      <button className="text-xs underline touch:min-h-11" onClick={() => copyLink(i.link)}>Copy link</button>
                    )}
                    <button className="text-xs underline disabled:opacity-50 touch:min-h-11" onClick={() => resendMut.mutate(i.id)} disabled={resendMut.isPending}>Resend</button>
                    {/* Revoking cannot be undone: the link stops working and
                        inviting again sends a new link (gaps-r2-10). */}
                    <ConfirmButton
                      title={`Revoke the invite for ${i.email}?`}
                      description="The link they were sent stops working. To invite them again, send a new invite with a new link."
                      confirmLabel="Revoke invite"
                      onConfirm={() => revokeMut.mutate(i.id)}
                      trigger={<button className="text-xs text-destructive underline touch:min-h-11">Revoke</button>}
                    />
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function StaffAddressEditor({ staff, canEdit }: { staff: any; canEdit: boolean }) {
  const qc = useQueryClient();
  const saveFn = useServerFn(setStaffAddresses);
  const routingFn = useServerFn(setStaffRouting);
  const signedOut = useSignedOutToast();
  // What an empty route end does, for a business with no dump site (#768).
  const endPlaceholder = useRouteEndPlaceholder("Landfill or home address");
  // What was typed before a save found the session gone (R2-19), if any.
  const [kept] = useState(() => readDraft<AddressDraft>(addressDraftKey(staff.id)));
  const [start, setStart] = useState(kept?.start ?? staff.start_address ?? "");
  const [end, setEnd] = useState(kept?.end ?? staff.end_address ?? "");
  // A pin that came back with a matched address. Held so save() can skip the
  // Nominatim round trip below and store the provider's own coordinates,
  // which are the point of matching in the first place. Cleared the moment
  // the text is edited by hand — coordinates for the address that used to be
  // in the box would send the optimizer to the wrong start.
  const [startPin, setStartPin] = useState<{ lat: number; lng: number } | null>(null);
  const [endPin, setEndPin] = useState<{ lat: number; lng: number } | null>(null);
  const [saving, setSaving] = useState(false);

  const routingMut = useMutation({
    mutationFn: (v: { staffId: string; isFieldTech?: boolean; routingAvailable?: boolean }) =>
      routingFn({ data: v }),
    onSuccess: () => {
      toast.success("Routing updated");
      void invalidateOnboardingStatus(qc);
      qc.invalidateQueries({ queryKey: ["staff-addresses"] });
      qc.invalidateQueries({ queryKey: ["staff"] });
    },
    onError: (e) => {
      if (!signedOut(e)) toast.error(readableError(e, i18n.t("common.notSaved")));
    },
  });

  const save = async () => {
    setSaving(true);
    try {
      const [sGeo, eGeo] = await Promise.all([
        startPin ??
          (start.trim() && start !== staff.start_address ? geocode(start) : Promise.resolve(null)),
        endPin ?? (end.trim() && end !== staff.end_address ? geocode(end) : Promise.resolve(null)),
      ]);
      await saveFn({
        data: {
          staffId: staff.id,
          startAddress: start.trim() || null,
          startLatitude: sGeo?.lat ?? (start === staff.start_address ? staff.start_latitude : null),
          startLongitude: sGeo?.lng ?? (start === staff.start_address ? staff.start_longitude : null),
          endAddress: end.trim() || null,
          endLatitude: eGeo?.lat ?? (end === staff.end_address ? staff.end_latitude : null),
          endLongitude: eGeo?.lng ?? (end === staff.end_address ? staff.end_longitude : null),
        },
      });
      forgetDraft(addressDraftKey(staff.id));
      toast.success("Route endpoints saved");
      qc.invalidateQueries({ queryKey: ["staff-addresses"] });
    } catch (e: any) {
      if (isSignedOutError(e)) keepDraft(addressDraftKey(staff.id), { start, end });
      if (!signedOut(e)) toast.error(readableError(e, i18n.t("common.notSaved")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <div className="space-y-1.5">
        <Label className="text-xs flex items-center gap-1">
          <MapPin className="h-3 w-3 shrink-0" /> <RouteStartLabelText />
        </Label>
        {/* A route endpoint is a home, shop or depot, not a customer address —
            but it is in the same town as the customers, so the workspace bias
            the proxy applies is exactly right for it. Stored as one line, so
            a match writes the provider's formatted address rather than the
            split fields a property gets. */}
        <AddressAutocomplete
          value={start}
          onChangeText={(t) => {
            setStart(t);
            setStartPin(null);
          }}
          onResolved={(r) => {
            setStart(r.address.formatted);
            setStartPin(
              r.address.latitude != null && r.address.longitude != null
                ? { lat: r.address.latitude, lng: r.address.longitude }
                : null,
            );
          }}
          placeholder={ROUTE_START_BLANK_HINT}
          disabled={!canEdit}
        />
        {staff.start_latitude != null && (
          <p className="text-3xs text-muted-foreground">
            Pinned: {Number(staff.start_latitude).toFixed(4)}, {Number(staff.start_longitude).toFixed(4)}
          </p>
        )}
      </div>
      <div className="space-y-1.5">
        <Label className="text-xs flex items-center gap-1">
          <MapPin className="h-3 w-3 shrink-0" /> <RouteEndLabelText />
        </Label>
        <AddressAutocomplete
          value={end}
          onChangeText={(t) => {
            setEnd(t);
            setEndPin(null);
          }}
          onResolved={(r) => {
            setEnd(r.address.formatted);
            setEndPin(
              r.address.latitude != null && r.address.longitude != null
                ? { lat: r.address.latitude, lng: r.address.longitude }
                : null,
            );
          }}
          placeholder={endPlaceholder}
          disabled={!canEdit}
        />
        {staff.end_latitude != null && (
          <p className="text-3xs text-muted-foreground">
            Pinned: {Number(staff.end_latitude).toFixed(4)}, {Number(staff.end_longitude).toFixed(4)}
          </p>
        )}
      </div>
      {/* Routing eligibility (finding #26).
          These two sat side by side as "Field technician (can be assigned
          routes)" and "Available for routing today" with no explanation of
          either, and nothing said that the second only means anything when the
          first is on. They are a permanent fact and a temporary one; the copy
          now says which is which, and the second is disabled when it cannot
          apply rather than sitting there tickable and inert. */}
      <div className="sm:col-span-2 space-y-3 border-t pt-3">
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            defaultChecked={staff.is_field_tech ?? true}
            disabled={!canEdit}
            onChange={(e) => routingMut.mutate({ staffId: staff.id, isFieldTech: e.target.checked })}
          />
          <span>
            <span className="font-medium">Runs routes</span>
            <span className="block text-xs text-muted-foreground">
              Gets a lane on the dispatch board and can be assigned visits. Tick it for an owner or
              office manager who also runs routes; untick it for a tech who has moved inside.
            </span>
          </span>
        </label>
        <label className={`flex items-start gap-2 text-sm ${staff.is_field_tech ? "" : "opacity-50"}`}>
          <input
            type="checkbox"
            className="mt-1"
            defaultChecked={staff.routing_available ?? true}
            disabled={!canEdit || !staff.is_field_tech}
            onChange={(e) => routingMut.mutate({ staffId: staff.id, routingAvailable: e.target.checked })}
          />
          <span>
            <span className="font-medium">Available right now</span>
            <span className="block text-xs text-muted-foreground">
              {staff.is_field_tech
                ? "Untick while someone is on leave, sick or training. They stay on the board, greyed out, and auto-assign and Optimize skip them, but you can still schedule their work for a later day."
                : "Only applies to people who run routes."}
            </span>
          </span>
        </label>
        {/* "Daily capacity (min)" was here, and it was removed on 2026-08-26.
            Nobody had ever set it: 0 of 11 staff rows, across 0 of 4
            organizations. The planner reads COALESCE(daily_capacity_minutes,
            480), so every technician has always been sized at a flat eight
            hours and the field changed nothing for anyone.

            It asked for a number in MINUTES, next to two address fields and
            two tickboxes, from somebody running two trucks. The honest answer
            for an unused control that expensive to understand is to take it
            away rather than explain it better. If per-person capacity is
            wanted later it should be a workday in hours, not 480. */}
      </div>
      {/* Service skills (2026-10-10). Drawn only when the business sells two
          or more services; see StaffSkills. */}
      <StaffSkills staffId={staff.id} canEdit={canEdit} />
      {/* Dog cap per walker (#731). Drawn only for a business that walks dogs. */}
      <WalkerDogCap staffId={staff.id} canEdit={canEdit} />
      {canEdit && (
        <div className="sm:col-span-2 flex justify-end">
          <Button size="sm" onClick={save} disabled={saving}>
            {saving ? "Saving…" : "Save addresses"}
          </Button>
        </div>
      )}
    </div>
  );
}
