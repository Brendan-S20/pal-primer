import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requirePermission } from "@/lib/authz.server";

// #1105 — a franchise location's pending invitations, from the franchise side.
//
// When a location is opened and its invite email does not go out, the
// "Email not sent" result and its Copy link lived only in page memory, so a
// reload lost the only way in. These three calls let the parent's owner see
// each location's pending invitations again, copy one's link, or resend it.
//
// WHY THE SERVICE ROLE, AND HOW IT IS FENCED. The parent is not a member of its
// locations, so its own client cannot read their org_invites. The service role
// can read everything, so every read here is scoped in code: the caller's
// organization comes from requirePermission (never from input), a location
// counts only if its parent_organization_id is that organization, and an
// invitation counts only if it belongs to that location and is pending.
// Anything else is the same "not found", so a caller cannot tell "not yours"
// from "missing".
//
// ONLY THE INVITES THE FRANCHISE SENT. A location's own owner invites their
// staff, and a business that joined through a link code had invites of its own
// before it did. Those are that business's, not the franchise's, and their
// tokens must not reach the parent. provision_franchise_location writes
// invited_by = the parent owner's auth.uid(), so an invite counts only if its
// invited_by is a member of the caller's organization (user_roles). A null
// invited_by, or anyone else's, is left out and reads as "not found".
//
// TOKENS. The list returns no token and no link. A link leaves the server only
// from getFranchiseLocationInviteLink, for one invitation the caller may act on.

export const FRANCHISE_INVITE_NOT_FOUND = "Invitation not found.";

export type FranchiseLocationInvite = {
  id: string;
  locationId: string;
  locationName: string;
  email: string;
  role: string;
  createdAt: string;
  expiresAt: string;
  expired: boolean;
};

/** manage_franchise + franchise_structure, the gate provisioning uses. */
async function franchiseCaller(context: { supabase: any; userId: string }): Promise<string> {
  const { orgId } = await requirePermission(context.supabase, context.userId, "manage_franchise");
  const { requireEntitlement } = await import("@/lib/entitlements.server");
  await requireEntitlement(orgId, "franchise_structure");
  return orgId;
}

async function admin(): Promise<any> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

function isExpired(expiresAt: string | null | undefined, now = Date.now()): boolean {
  return !expiresAt || new Date(expiresAt).getTime() <= now;
}

/** The caller's organization's members: whose invites the franchise sent. */
async function parentMembers(db: any, parentOrgId: string): Promise<Set<string>> {
  const { data, error } = await db
    .from("user_roles")
    .select("user_id")
    .eq("organization_id", parentOrgId);
  if (error) throw new Error(FRANCHISE_INVITE_NOT_FOUND);
  return new Set(
    ((data ?? []) as Array<{ user_id?: string | null }>)
      .map((r) => r.user_id)
      .filter((id): id is string => !!id),
  );
}

type ScopedInvite = {
  id: string;
  email: string;
  role: string;
  token: string;
  expires_at: string;
};

/** The one invitation the caller may act on, or "not found". */
async function scopedInvite(
  db: any,
  parentOrgId: string,
  locationId: string,
  inviteId: string,
): Promise<ScopedInvite> {
  const { data: loc, error: locError } = await db
    .from("organizations")
    .select("id")
    .eq("id", locationId)
    .eq("parent_organization_id", parentOrgId)
    .maybeSingle();
  if (locError) throw new Error(FRANCHISE_INVITE_NOT_FOUND);
  // A location that is not this franchise's own is "not found", the same as
  // one that does not exist, and the parent's own org is never its own child.
  if (!loc || loc.id !== locationId || locationId === parentOrgId) {
    throw new Error(FRANCHISE_INVITE_NOT_FOUND);
  }
  const { data: inv, error } = await db
    .from("org_invites")
    .select("id, organization_id, email, role, status, token, expires_at, invited_by")
    .eq("id", inviteId)
    .eq("organization_id", locationId)
    .eq("status", "pending")
    .maybeSingle();
  if (error || !inv) throw new Error(FRANCHISE_INVITE_NOT_FOUND);
  // Belt and braces: the filters above say the same thing.
  if (inv.organization_id !== locationId || inv.status !== "pending" || !inv.token) {
    throw new Error(FRANCHISE_INVITE_NOT_FOUND);
  }
  // Sent by the franchise, or not ours to hand out: see the header.
  if (!inv.invited_by || !(await parentMembers(db, parentOrgId)).has(inv.invited_by)) {
    throw new Error(FRANCHISE_INVITE_NOT_FOUND);
  }
  return {
    id: inv.id,
    email: inv.email,
    role: inv.role,
    token: inv.token,
    expires_at: inv.expires_at,
  };
}

const oneInvite = z.object({
  locationId: z.string().uuid(),
  inviteId: z.string().uuid(),
});

/** Every pending invitation at this franchise's locations. No tokens, no links. */
export const listFranchiseLocationInvites = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const orgId = await franchiseCaller(context as any);
    const db = await admin();
    const { data: locs, error: locError } = await db
      .from("organizations")
      .select("id, name")
      .eq("parent_organization_id", orgId);
    if (locError) throw new Error("Couldn't load your locations' invitations.");
    const children = ((locs ?? []) as Array<{ id: string; name: string | null }>).filter(
      (l) => l.id && l.id !== orgId,
    );
    if (children.length === 0) return { invites: [] as FranchiseLocationInvite[] };
    const names = new Map(children.map((l) => [l.id, l.name ?? "Location"]));
    const senders = await parentMembers(db, orgId);
    if (senders.size === 0) return { invites: [] as FranchiseLocationInvite[] };

    const { data, error } = await db
      .from("org_invites")
      // Named columns, token NOT among them: the list never carries one.
      .select("id, organization_id, email, role, status, created_at, expires_at, invited_by")
      .in("organization_id", [...names.keys()])
      .in("invited_by", [...senders])
      .eq("status", "pending")
      .order("created_at", { ascending: false })
      .limit(200);
    if (error) throw new Error("Couldn't load your locations' invitations.");
    const now = Date.now();
    const invites: FranchiseLocationInvite[] = ((data ?? []) as any[])
      .filter(
        (r) =>
          names.has(r.organization_id) &&
          r.status === "pending" &&
          !!r.invited_by &&
          senders.has(r.invited_by),
      )
      .map((r) => ({
        id: r.id,
        locationId: r.organization_id,
        locationName: names.get(r.organization_id)!,
        email: r.email,
        role: r.role,
        createdAt: r.created_at,
        expiresAt: r.expires_at,
        expired: isExpired(r.expires_at, now),
      }));
    return { invites };
  });

/** One pending, unexpired invitation's link, for Copy link. */
export const getFranchiseLocationInviteLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => oneInvite.parse(d))
  .handler(async ({ data, context }) => {
    const orgId = await franchiseCaller(context as any);
    const inv = await scopedInvite(await admin(), orgId, data.locationId, data.inviteId);
    // An expired link would only show the invitee an error; Resend renews it.
    if (isExpired(inv.expires_at)) throw new Error(FRANCHISE_INVITE_NOT_FOUND);
    const { inviteLink } = await import("@/lib/invite-resend.server");
    return { link: await inviteLink(inv.token) };
  });

/** Renew a location's pending invitation and email it again. */
export const resendFranchiseLocationInvite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => oneInvite.parse(d))
  .handler(async ({ data, context }) => {
    const ctx = context as any;
    const orgId = await franchiseCaller(ctx);
    const db = await admin();
    const inv = await scopedInvite(db, orgId, data.locationId, data.inviteId);
    const { renewAndResend } = await import("@/lib/invite-resend.server");
    // The service-role client, scoped by the location the check above proved
    // is this franchise's: renewAndResend updates by invite id AND that org.
    const r = await renewAndResend(db, data.locationId, inv);
    // Audit like the platform resend does (resend_invite). No token in it.
    try {
      const { error: auditError } = await db.from("platform_admin_audit").insert({
        actor_user_id: ctx.userId,
        organization_id: data.locationId,
        action: "resend_invite",
        before_json: { invite_id: inv.id, expires_at: inv.expires_at },
        after_json: {
          invite_id: inv.id,
          new_expires: r.expiresAt,
          email_sent: r.emailSent,
          by_franchise_parent: orgId,
        },
      });
      if (auditError)
        console.error("franchise invite resend: audit not written", auditError.message);
    } catch {
      /* an audit write must not undo a resend that happened */
    }
    return { emailSent: r.emailSent, expiresAt: r.expiresAt };
  });
