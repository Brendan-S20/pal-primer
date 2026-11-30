import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { resolveCaller } from "@/lib/authz.server";
import { hasPermission } from "@/lib/permissions";

async function resolveOrgId(supabase: any, userId: string): Promise<string> {
  // Through the shared gate, so a person whose access is turned off is
  // refused here as everywhere else (20261009180000).
  return (await resolveCaller(supabase, userId)).orgId;
}

async function requireDemoInviteAddress(
  supabase: any,
  orgId: string,
  email: string,
): Promise<void> {
  const { data } = await supabase
    .from("organizations")
    .select("slug")
    .eq("id", orgId)
    .maybeSingle();
  if (data?.slug === "demo" && !email.toLowerCase().endsWith("@demo.test")) {
    throw new Error("Demo organization invites must use an @demo.test address");
  }
}

export const listOrgUsers = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const orgId = await resolveOrgId(context.supabase, context.userId);
    const { data, error } = await context.supabase.rpc("list_org_users", { _org_id: orgId });
    if (error) throw new Error(error.message);
    const users = (data ?? []) as Array<{ user_id: string | null }>;
    return { users: data ?? [], left: await listLeftTeammates(orgId, users) };
  });

/**
 * The people who left this business (#938). list_org_users starts from
 * user_roles, and leaving deletes exactly that row, so without this a person
 * who chose "Leave and start my own" vanished from the Team list.
 *
 * Read with the service role, scoped to `orgId`, and only after
 * list_org_users answered — which is the owner-or-office-manager check. The
 * service role is needed for the date: activity_log is readable under the
 * client-directory permission, which an owner can take away from an office
 * manager (#863) without meaning "and hide who left the team". Only the
 * columns drawn on the page are read.
 */
async function listLeftTeammates(
  orgId: string,
  members: Array<{ user_id: string | null }>,
): Promise<import("@/lib/team-left").LeftTeammate[]> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // Untyped client: the generated types do not carry staff.email. The
  // columns read are spelled out below and typed by LeftStaffRow / LeftEvent.
  const admin = supabaseAdmin as unknown as import("@supabase/supabase-js").SupabaseClient;
  const { data: staff, error: staffErr } = await admin
    .from("staff")
    .select("id, user_id, display_name, email, role, active, created_at")
    .eq("organization_id", orgId)
    .not("user_id", "is", null);
  if (staffErr) throw new Error(staffErr.message);
  const { leftTeammates } = await import("@/lib/team-left");
  const candidates = leftTeammates({
    memberUserIds: members.map((m) => m.user_id),
    staff: staff ?? [],
    leftEvents: [],
  });
  if (candidates.length === 0) return [];
  const { data: events, error: evErr } = await admin
    .from("activity_log")
    .select("created_at, meta")
    .eq("organization_id", orgId)
    .eq("kind", "staff.left")
    .order("created_at", { ascending: false })
    .limit(500);
  if (evErr) throw new Error(evErr.message);
  return leftTeammates({
    memberUserIds: members.map((m) => m.user_id),
    staff: staff ?? [],
    leftEvents: events ?? [],
  });
}

/**
 * D7 (#659). Decided by Brendan 2026-11-02 as owner-only, and changed by him
 * on 2026-11-10: "Let managers too." So an owner OR an office manager turns a
 * person on or off and changes roles. What did not change:
 *
 *   * nobody but an owner changes or turns off an owner;
 *   * an office manager never grants a role above their own (never owner);
 *   * a dispatcher or a technician does neither.
 *
 * Asked here first, before anything is read or written, so the refusal is a
 * sentence. The database refuses the same things (set_staff_active,
 * change_user_role and the restrictive UPDATE policy on staff in
 * 20261111120000); this is the readable sentence, not the only lock. Whether
 * the TARGET is an owner is the database's to answer, from the stored row.
 */
export const ONLY_AN_OWNER_OR_OFFICE_MANAGER_TURNS_PEOPLE_ON_OR_OFF =
  "Only someone allowed to manage the team can turn people on or off.";
export const ONLY_AN_OWNER_OR_OFFICE_MANAGER_CHANGES_ROLES =
  "Only someone allowed to manage the team can change roles.";
export const NOT_ABOVE_YOUR_OWN_ROLE =
  "Nobody but an owner can give anyone a role above their own.";

/**
 * The roles each caller may hand out: an owner any; anyone else nothing
 * above their own. Since #863 "manage the team" is a permission the owner can
 * turn on for a dispatcher too, so the rank rule is spelled out for every
 * role rather than for the office manager alone. Mirrors change_user_role in
 * 20261112010000.
 */
export const ROLES_A_CALLER_MAY_GRANT: Record<string, readonly string[]> = {
  owner: ["owner", "office_manager", "dispatcher", "tech"],
  office_manager: ["office_manager", "dispatcher", "tech"],
  dispatcher: ["dispatcher", "tech"],
  tech: ["tech"],
};

/**
 * Who may turn people on or off and change roles: the owner, and anyone
 * whose role holds manage_users after the owner's changes for it (#863). An
 * office manager holds it by default (D7 as changed 2026-11-10); a dispatcher
 * or technician does not, unless the owner turned it on for them. The
 * database asks has_permission the same question (set_staff_active,
 * change_user_role, the restrictive UPDATE policy on staff), and keeps the
 * rules no permission lifts: never the owner's row, never a role above the
 * caller's own.
 */
async function requireStaffAuthority(
  supabase: unknown,
  userId: string,
  refusal: string,
): Promise<{ orgId: string; role: string }> {
  const caller = await resolveCaller(supabase, userId);
  if (!hasPermission(caller.role, "manage_users", caller.overrides)) throw new Error(refusal);
  return { orgId: caller.orgId, role: caller.role };
}

const roleEnum = z.enum(["owner", "office_manager", "dispatcher", "tech"]);

export const changeUserRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ userId: z.string().uuid(), role: roleEnum }).parse(d))
  .handler(async ({ data, context }) => {
    const { orgId, role: callerRole } = await requireStaffAuthority(
      context.supabase,
      context.userId,
      ONLY_AN_OWNER_OR_OFFICE_MANAGER_CHANGES_ROLES,
    );
    if (!ROLES_A_CALLER_MAY_GRANT[callerRole]?.includes(data.role)) {
      throw new Error(NOT_ABOVE_YOUR_OWN_ROLE);
    }
    const { error } = await context.supabase.rpc("change_user_role", {
      _org_id: orgId,
      _user_id: data.userId,
      _new_role: data.role,
    });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/**
 * What the Stripe seat reconcile did, for a caller that wants to say so.
 *
 * `skipped` is not a failure and must not be reported as one: it is the answer
 * for an org with no live subscription, one not on a per-employee plan, or a
 * Stripe key that is not configured, and those are the ordinary cases. Only
 * `failed` means the seat quantity may now disagree with the employee count.
 */
export type SeatOutcome =
  | { state: "synced"; quantity: number; changed: boolean }
  | { state: "skipped"; why: string }
  | { state: "failed" }
  | { state: "unknown" };

export const setStaffActive = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ staffId: z.string().uuid(), active: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    // Owner, or a role the owner let manage the team (D7, #659; #863), asked
    // before anything is read or written. That the target is not an owner is
    // set_staff_active's check.
    const { orgId } = await requireStaffAuthority(
      context.supabase,
      context.userId,
      ONLY_AN_OWNER_OR_OFFICE_MANAGER_TURNS_PEOPLE_ON_OR_OFF,
    );
    // Enabling somebody past the plan's team-size cap is refused here, before
    // the write, with the sentence the owner needs (NP-10). The database
    // trigger staff_team_size_cap refuses it too, for callers that reach the
    // RPC without this function. Turning somebody OFF is never refused.
    if (data.active) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data: row } = await (supabaseAdmin as any)
        .from("staff")
        .select("organization_id, active")
        .eq("id", data.staffId)
        .maybeSingle();
      if (row && row.organization_id === orgId && !row.active) {
        const { assertRoomForAnotherUser } = await import("@/lib/team-size.server");
        await assertRoomForAnotherUser(orgId);
      }
    }
    const { error } = await context.supabase.rpc("set_staff_active", {
      _staff_id: data.staffId,
      _active: data.active,
    });
    if (error) throw new Error(error.message);
    // Activating/deactivating an employee changes the billable seat count, so
    // the Stripe seat-overage quantity is reconciled here. Best-effort, and
    // that does not change: never block a staff toggle because billing is not
    // configured or Stripe hiccupped.
    //
    // WHAT CHANGED IS THAT A FAILURE IS NO LONGER SILENT. syncOrgSeatQuantity
    // already returns a discriminated result and all three call sites threw it
    // away. Nothing reconciles seats on a schedule -- not the nightly run, not
    // a cron -- so the only healing is the next staff toggle, the next invite
    // accepted, or somebody opening the billing page. An organization that
    // does none of those keeps the drifted quantity indefinitely.
    //
    // The direction that matters: deactivating an employee and losing the sync
    // means we go on charging for a seat the customer no longer has. The
    // opposite direction only costs us money, which is our problem rather
    // than theirs.
    let seats: SeatOutcome = { state: "unknown" };
    try {
      const { syncOrgSeatQuantity } = await import("@/lib/seat-sync.server");
      const r = await syncOrgSeatQuantity(orgId);
      seats =
        "skipped" in r
          ? { state: "skipped", why: r.skipped }
          : { state: "synced", quantity: r.quantity, changed: r.changed };
    } catch (e) {
      seats = { state: "failed" };
      console.error("seat sync after set_staff_active failed", (e as Error).message);
    }
    return { ok: true, seats };
  });

// Reconcile the caller org's Stripe seat-overage quantity to its current active
// employee count. Called after invite acceptance (a new employee just joined)
// so billing catches up without waiting for the next staff toggle. Best-effort:
// returns { ok: true } even when there's nothing to sync.
export const resyncMySeats = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    let seats: SeatOutcome = { state: "unknown" };
    try {
      const orgId = await resolveOrgId(context.supabase, context.userId);
      const { syncOrgSeatQuantity } = await import("@/lib/seat-sync.server");
      const r = await syncOrgSeatQuantity(orgId);
      seats =
        "skipped" in r
          ? { state: "skipped", why: r.skipped }
          : { state: "synced", quantity: r.quantity, changed: r.changed };
      // Let owners/managers know a teammate joined.
      try {
        const { data: userData } = await context.supabase.auth.getUser();
        const who = userData.user?.email ?? "A teammate";
        const { notifyRoles } = await import("@/lib/notify-center.server");
        await notifyRoles(["owner", "office_manager"], {
          orgId,
          type: "teammate_joined",
          title: "A teammate joined",
          body: `${who} accepted their invite.`,
          link: "/settings/users",
        });
      } catch (e) {
        console.error("teammate-joined notification failed", (e as Error).message);
      }
    } catch (e) {
      seats = { state: "failed" };
      console.error("resyncMySeats failed", (e as Error).message);
    }
    return { ok: true, seats };
  });

// ── Teammate invites (finding #40) ───────────────────────────────────────────
const inviteRoleEnum = z.enum(["office_manager", "dispatcher", "tech"]);

// BUILD-6: the body of this moved to @/lib/invite-email.server so the
// franchise-location flow sends the same email rather than a second one that
// drifts. Still best-effort — the pending row works whether or not the mail
// does — and still imported lazily, so the Resend call never enters a bundle
// that does not send invites.
async function sendInviteEmail(
  orgName: string,
  email: string,
  role: string,
  token?: string,
): Promise<boolean> {
  const { sendInviteEmail: send } = await import("@/lib/invite-email.server");
  return send(orgName, email, role, token);
}

/** The link an owner can copy and send by hand when the email does not go
 *  out, or goes to spam. Same page the email links to. */
async function inviteLink(token: string): Promise<string> {
  const { appUrl } = await import("@/lib/app-origin");
  return appUrl(`/invite/${encodeURIComponent(token)}`);
}

/**
 * Renew a pending invite to a full lifetime and email its link again. Shared
 * by Resend and by Send invite for an address that already has a pending
 * invite under the same role (R2-32): that is a resend, not a new link.
 */
async function renewAndResend(
  supabase: any,
  orgId: string,
  invite: { id: string; email: string; role: string; token: string; expires_at: string | null },
): Promise<{ emailSent: boolean; expiresAt: string; link: string }> {
  // Renew to a full lifetime, the same 14 days a new invite gets, and never
  // earlier than it already had: this used to set now + 7 days, so pressing
  // Resend on a day-old invite took a week off it (gaps-r2-10).
  const { resentInviteExpiry } = await import("@/lib/invite-copy");
  const expiresAt = resentInviteExpiry(invite.expires_at);
  const { error: renewError } = await supabase
    .from("org_invites")
    .update({ expires_at: expiresAt })
    .eq("id", invite.id)
    .eq("organization_id", orgId);
  if (renewError) throw new Error(renewError.message);

  const { data: org } = await supabase
    .from("organizations")
    .select("name")
    .eq("id", orgId)
    .maybeSingle();
  // The token matters most on THIS path: resend is what somebody presses when
  // the first email did not arrive, and an invitee whose account already
  // existed can only join through the link.
  const emailSent = await sendInviteEmail(
    (org as any)?.name ?? "HoundStack",
    invite.email,
    invite.role,
    invite.token,
  );
  return { emailSent, expiresAt, link: await inviteLink(invite.token) };
}

type TeamMember = { email: string | null; role: string | null; active: boolean | null };

/** The people already on this team, by email, for the R2-32 refusal: the same
 *  list Settings -> Users draws. manage_users is owner or office manager, the
 *  two roles list_org_users answers. */
async function teamMembers(supabase: any, orgId: string): Promise<TeamMember[]> {
  const { data, error } = await supabase.rpc("list_org_users", { _org_id: orgId });
  if (error) throw new Error(error.message);
  return (data ?? []) as TeamMember[];
}

export const createOrgInvite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        email: z.string().trim().email().max(255),
        role: inviteRoleEnum,
        // Optional (#1030): offered as the starting name on the join screen.
        name: z.string().trim().max(80).optional(),
        // Set only after the person answered yes to "Replace it with ...?".
        replace: z.boolean().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { requirePermission } = await import("@/lib/authz.server");
    const { orgId, role: callerRole } = await requirePermission(
      context.supabase,
      context.userId,
      "manage_users",
    );
    const email = data.email.toLowerCase();
    const { cleanInviteeName, isMissingInviteeName } = await import("@/lib/invite-copy");
    const inviteeName = cleanInviteeName(data.name);

    // R2-32: refuse the inviter's own address and anyone already on the team,
    // and never replace a pending invite under another role without asking.
    // Decided here and not only on the Team page, so every caller gets it.
    const { inviteDecision } = await import("@/lib/invite-copy");
    // The token's own email. If a token ever lacks one, the member check below
    // still refuses: the inviter is on this team.
    const callerEmail = (context.claims as { email?: unknown } | undefined)?.email;
    const { data: pendingRows, error: pendingError } = await (context.supabase as any)
      .from("org_invites")
      .select("id, email, role, token, expires_at, created_at")
      .eq("organization_id", orgId)
      .eq("status", "pending");
    if (pendingError) throw new Error(pendingError.message);
    const decision = inviteDecision({
      email,
      role: data.role,
      callerEmail: typeof callerEmail === "string" ? callerEmail : null,
      callerIsOwner: callerRole === "owner",
      members: await teamMembers(context.supabase, orgId),
      // Compared without case: an older row may have been stored as typed.
      pending: (pendingRows ?? []) as any[],
      replace: data.replace === true,
    });
    if (decision.kind === "refuse") throw new Error(decision.message);
    if (decision.kind === "ask") {
      // Nothing written. The Team page asks, and calls again with replace.
      return {
        replaceQuestion: { email, currentRole: decision.invite.role, role: data.role },
      };
    }

    await requireDemoInviteAddress(context.supabase, orgId, email);

    if (decision.kind === "resend") {
      // Same address, same role: the invite they already have, sent again
      // with 14 more days, rather than a new link that kills the first.
      const invite = decision.invite as any;
      // A name typed this time is kept; none typed leaves the old one.
      if (inviteeName) {
        const { error: nameError } = await (context.supabase as any)
          .from("org_invites")
          .update({ invitee_name: inviteeName })
          .eq("id", invite.id)
          .eq("organization_id", orgId)
          .eq("status", "pending");
        if (nameError && !isMissingInviteeName(nameError)) throw new Error(nameError.message);
      }
      const r = await renewAndResend(context.supabase, orgId, invite);
      return { id: invite.id as string, resent: true, ...r };
    }

    // No invite past the plan's team-size cap (NP-10): the person would
    // arrive to an account with no room for them.
    const { assertRoomForAnotherUser } = await import("@/lib/team-size.server");
    await assertRoomForAnotherUser(orgId);
    const crypto = await import("node:crypto");
    const token = crypto.randomBytes(24).toString("hex");

    // Supersede the pending invite for this address, which the person has
    // just agreed to replace (decision.supersede is empty otherwise).
    for (const old of decision.supersede) {
      const { error: revokeError } = await (context.supabase as any)
        .from("org_invites")
        .update({ status: "revoked" })
        .eq("id", old.id)
        .eq("organization_id", orgId)
        .eq("status", "pending");
      if (revokeError) throw new Error(revokeError.message);
    }

    const invite = {
      organization_id: orgId,
      email,
      role: data.role,
      token,
      invited_by: context.userId,
    };
    const insertInvite = (values: object) =>
      (context.supabase as any).from("org_invites").insert(values).select("id, token").single();
    let { data: row, error } = await insertInvite(
      inviteeName ? { ...invite, invitee_name: inviteeName } : invite,
    );
    // The name is optional: where its column does not exist yet, the invite
    // is still made, without it.
    if (error && inviteeName && isMissingInviteeName(error)) {
      ({ data: row, error } = await insertInvite(invite));
    }
    if (error) throw new Error(error.message);

    const { data: org } = await context.supabase
      .from("organizations")
      .select("name")
      .eq("id", orgId)
      .maybeSingle();
    // The token travels with the email. Without it the invitee cannot join:
    // registerAccount refuses a new account for an invited address that has
    // no token (#1103), and the email path in accept_org_invite_for_current_user
    // only accepts invitations older than the account, which is what closes
    // the pre-claim.
    // Reported, not assumed: "Invite sent" when the provider is off or
    // refused the address left owners waiting on an email that never left
    // (#568). The link works either way.
    const emailSent = await sendInviteEmail(
      (org as any)?.name ?? "HoundStack",
      email,
      data.role,
      row.token as string,
    );
    return {
      id: row.id as string,
      resent: false,
      emailSent,
      link: await inviteLink(row.token as string),
    };
  });

// Re-send the invite email for a still-pending invite and refresh its expiry.
export const resendOrgInvite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { requirePermission } = await import("@/lib/authz.server");
    const { orgId } = await requirePermission(context.supabase, context.userId, "manage_users");
    const { data: invite, error } = await (context.supabase as any)
      .from("org_invites")
      .select("email, role, status, token, expires_at")
      .eq("id", data.id)
      .eq("organization_id", orgId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!invite) throw new Error("Invite not found");
    if (invite.status !== "pending") throw new Error("Only pending invites can be resent");
    await requireDemoInviteAddress(context.supabase, orgId, invite.email as string);
    const r = await renewAndResend(context.supabase, orgId, { ...invite, id: data.id });
    return { ok: true, ...r };
  });

export const listOrgInvites = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { requirePermission } = await import("@/lib/authz.server");
    const { orgId } = await requirePermission(context.supabase, context.userId, "manage_users");
    const { data, error } = await (context.supabase as any)
      .from("org_invites")
      // Every column: naming invitee_name would fail until its migration has
      // run. Only the fields picked below leave the server.
      .select("*")
      .eq("organization_id", orgId)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) throw new Error(error.message);
    // The token leaves the server only as a link, and only while it can still
    // be used.
    const invites = await Promise.all(
      (data ?? []).map(async (inv: any) => ({
        id: inv.id,
        email: inv.email,
        role: inv.role,
        status: inv.status,
        created_at: inv.created_at,
        expires_at: inv.expires_at,
        accepted_at: inv.accepted_at,
        invitee_name: (inv.invitee_name ?? null) as string | null,
        link: inv.status === "pending" && inv.token ? await inviteLink(inv.token) : null,
      })),
    );
    return { invites };
  });

export const revokeOrgInvite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { requirePermission } = await import("@/lib/authz.server");
    const { orgId } = await requirePermission(context.supabase, context.userId, "manage_users");
    const { error } = await (context.supabase as any)
      .from("org_invites")
      .update({ status: "revoked" })
      .eq("id", data.id)
      .eq("organization_id", orgId)
      .eq("status", "pending");
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// Finding #26: routing eligibility flags. is_field_tech = "does fieldwork and
// can be routed"; routing_available = "available for routing right now"
// (temporary, e.g. on leave) without deleting the account.
export const setStaffRouting = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        staffId: z.string().uuid(),
        isFieldTech: z.boolean().optional(),
        routingAvailable: z.boolean().optional(),
        // dailyCapacityMinutes was here until 2026-08-26. Removing the input
        // without removing this would leave a live write endpoint for a
        // setting the product no longer has, which is precisely what
        // check:dead-machinery exists to catch.
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { requirePermission } = await import("@/lib/authz.server");
    const { orgId } = await requirePermission(context.supabase, context.userId, "manage_users");
    const patch: Record<string, boolean | number | null> = {};
    // Flipping the field-worker flag is a deliberate override: mark it so the
    // idempotent role-based reconciliation (migration 20260717220000) never
    // clobbers a working owner flagged in, or a tech flagged out.
    if (data.isFieldTech !== undefined) {
      patch.is_field_tech = data.isFieldTech;
      patch.is_field_tech_overridden = true;
    }
    if (data.routingAvailable !== undefined) patch.routing_available = data.routingAvailable;
    if (Object.keys(patch).length === 0) return { ok: true };
    const { data: rows, error } = await (context.supabase.from("staff") as any)
      .update(patch)
      .eq("id", data.staffId)
      .eq("organization_id", orgId)
      .select("id");
    if (error) throw new Error(error.message);
    refuseUnwrittenStaff(rows);
    return { ok: true };
  });

/**
 * An UPDATE that matches no row is a successful UPDATE, so a staff write that
 * RLS (or a restrictive policy such as two-step sign-in) refused came back as
 * `{ error: null }`, and setup said "You're on the schedule" over a row that
 * never changed. Same rule as updateOwnOrg: ask for the row back, and refuse
 * to claim success without it.
 */
export const STAFF_WRITE_NOT_SAVED =
  "That change wasn't saved: the team member's record could not be written. Reload and try again; if it keeps happening, tell support what you were changing.";

function refuseUnwrittenStaff(rows: unknown): void {
  if (!Array.isArray(rows) || rows.length === 0) throw new Error(STAFF_WRITE_NOT_SAVED);
}

export const listStaffAddresses = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const orgId = await resolveOrgId(context.supabase, context.userId);
    const { data, error } = await (context.supabase.from("staff") as any)
      .select(
        "id, display_name, role, active, is_field_tech, is_field_tech_overridden, routing_available, start_address, start_latitude, start_longitude, end_address, end_latitude, end_longitude",
      )
      .eq("organization_id", orgId)
      .order("display_name");
    if (error) throw new Error(error.message);
    return { staff: data ?? [] };
  });

export const setStaffAddresses = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        staffId: z.string().uuid(),
        startAddress: z.string().max(300).nullable().optional(),
        startLatitude: z.number().min(-90).max(90).nullable().optional(),
        startLongitude: z.number().min(-180).max(180).nullable().optional(),
        endAddress: z.string().max(300).nullable().optional(),
        endLatitude: z.number().min(-90).max(90).nullable().optional(),
        endLongitude: z.number().min(-180).max(180).nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    // Editing a staff member's start/end routing addresses is a user-management
    // action, matching sibling setStaffRouting — not dispatcher-reachable (I7).
    const { requirePermission } = await import("@/lib/authz.server");
    const { orgId } = await requirePermission(context.supabase, context.userId, "manage_users");
    const patch: Record<string, any> = {};
    if (data.startAddress !== undefined) patch.start_address = data.startAddress || null;
    if (data.startLatitude !== undefined) patch.start_latitude = data.startLatitude;
    if (data.startLongitude !== undefined) patch.start_longitude = data.startLongitude;
    if (data.endAddress !== undefined) patch.end_address = data.endAddress || null;
    if (data.endLatitude !== undefined) patch.end_latitude = data.endLatitude;
    if (data.endLongitude !== undefined) patch.end_longitude = data.endLongitude;
    const { data: rows, error } = await context.supabase
      .from("staff")
      .update(patch as any)
      .eq("id", data.staffId)
      .eq("organization_id", orgId)
      .select("id");
    if (error) throw new Error(error.message);
    refuseUnwrittenStaff(rows);
    return { ok: true };
  });

// ── Time off ──────────────────────────────────────────────────────────────
//
// `routing_available` is a same-day boolean with no end date, so it answered
// "out sick today" and nothing else. Leave with dates is a different fact:
// it has an end, the board can read it per day, and nobody has to remember to
// switch it back. Enforcement is a trigger on `visits` (migration
// 20260804230000), so these functions only have to read and write rows —
// they cannot be the thing that lets a bad assignment through.

export const listTimeOff = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ from: z.string().optional(), to: z.string().optional() }).parse(d ?? {}),
  )
  .handler(async ({ data, context }) => {
    const orgId = await resolveOrgId(context.supabase, context.userId);
    let q = (context.supabase.from("staff_time_off") as any)
      .select("id, staff_id, starts_on, ends_on, reason")
      .eq("organization_id", orgId);
    // Overlap, not containment: a fortnight of leave straddling the week you
    // are looking at still makes that week unavailable, and `starts_on >= from`
    // would miss it entirely.
    if (data.to) q = q.lte("starts_on", data.to);
    if (data.from) q = q.gte("ends_on", data.from);
    const { data: rows, error } = await q.order("starts_on");
    if (error) throw new Error(error.message);
    return { timeOff: rows ?? [] };
  });

/** What a proposed absence would strand, asked BEFORE it is saved. */
export const previewTimeOff = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ staffId: z.string().uuid(), from: z.string(), to: z.string() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await resolveOrgId(context.supabase, context.userId);
    const { data: rows, error } = await (context.supabase as any).rpc("staff_time_off_impact", {
      _staff_id: data.staffId,
      _from: data.from,
      _to: data.to,
    });
    if (error) throw new Error(error.message);
    const days = (rows ?? []) as Array<{ scheduled_on: string; visits: number }>;
    return { days, total: days.reduce((n, d) => n + Number(d.visits), 0) };
  });

export const addTimeOff = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        staffId: z.string().uuid(),
        startsOn: z.string(),
        endsOn: z.string(),
        reason: z.string().max(200).optional(),
      })
      // Caught here as well as by the CHECK constraint: a range typed backwards
      // is a slip, and "new row violates check constraint
      // staff_time_off_range" is not something to show a dispatcher.
      .refine((v) => v.endsOn >= v.startsOn, {
        message: "The last day off cannot be before the first.",
        path: ["endsOn"],
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { requirePermission } = await import("@/lib/authz.server");
    const { orgId } = await requirePermission(context.supabase, context.userId, "manage_users");
    // Same-org check on the staff row. RLS covers the insert, but without this
    // a valid uuid from another tenant would fail as a policy error rather
    // than as "that person isn't on your team".
    const { data: who } = await (context.supabase.from("staff") as any)
      .select("id")
      .eq("id", data.staffId)
      .eq("organization_id", orgId)
      .maybeSingle();
    if (!who) throw new Error("That person is not on your team.");

    const { data: row, error } = await (context.supabase.from("staff_time_off") as any)
      .insert({
        organization_id: orgId,
        staff_id: data.staffId,
        starts_on: data.startsOn,
        ends_on: data.endsOn,
        reason: data.reason || null,
        created_by: context.userId,
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    // Deliberately does NOT move existing work. Recording leave and silently
    // reassigning forty visits are different decisions; Cover is where the
    // second one happens, with the list shown first.
    return { ok: true, id: row.id };
  });

export const removeTimeOff = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { requirePermission } = await import("@/lib/authz.server");
    const { orgId } = await requirePermission(context.supabase, context.userId, "manage_users");
    const { error } = await (context.supabase.from("staff_time_off") as any)
      .delete()
      .eq("id", data.id)
      .eq("organization_id", orgId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });
