import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  USER_LOG_FILTERS, adminRow, authActionsFor, authRow, inviteRows, mergeLog, roleWords, rowMatches, stripeRow,
  type AuthLogEntry, type UserLogRow, type UserLogSource,
} from "@/lib/platform-user-log";
import { plainOnFailure, PAGE_LOAD_FAILED, accessNotChecked } from "@/lib/admin-load-error";
import { readRefused } from "@/lib/error-tag";

async function assertPlatformAdmin(supabase: any, userId: string) {
  const { data, error } = await supabase.rpc("is_platform_admin", { _user_id: userId });
  if (error) throw accessNotChecked(error, "platform-user-log");
  if (!data) throw new Error("Forbidden");
}

const inputSchema = z.object({
  filter: z.enum(USER_LOG_FILTERS).default("all"),
  search: z.string().trim().max(100).optional(),
  before: z.string().datetime({ offset: true }).optional(),
  limit: z.number().int().min(1).max(100).default(50),
});

export type PlatformUserLog = {
  rows: UserLogRow[];
  nextBefore: string | null;
  /** Sources the database cannot serve yet (the migration is not applied). */
  missing: UserLogSource[];
};

/** A source that does not exist yet answers with one of these, never a bug. */
function isMissing(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  const m = err.message ?? "";
  return ["PGRST202", "PGRST205", "42883", "42P01"].includes(err.code ?? "") ||
    /could not find the (function|table)|does not exist|schema cache/i.test(m);
}

export const getPlatformUserLog = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => inputSchema.parse(d ?? {}))
  .handler(async ({ data, context }): Promise<PlatformUserLog> =>
    plainOnFailure("getPlatformUserLog", PAGE_LOAD_FAILED, async () => {
    await assertPlatformAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as any;
    const { filter, limit } = data;
    const search = data.search || "";
    const before = data.before ?? null;
    // With a search, the sources that cannot search by address read a wider
    // window and are filtered after names are resolved.
    const window = search ? Math.min(limit * 4, 200) : limit;

    const missing: UserLogSource[] = [];
    const tasks: Promise<void>[] = [];
    let full = false;
    const rows: UserLogRow[] = [];
    const resolve: Array<() => void> = [];
    const emails = new Map<string, string>();
    const orgIds = new Set<string>();
    const orgNames = new Map<string, string>();
    const want = (ids: Array<string | null | undefined>) => ids.forEach((i) => i && emails.set(i, ""));

    const wantAuth = ["all", "signup", "signin", "invite"].includes(filter);
    const wantInvites = filter === "all" || filter === "invite";
    const wantRoles = filter === "all" || filter === "role";
    const wantAdmin = filter === "all" || filter === "admin" || filter === "billing";
    const wantStripe = filter === "all" || filter === "billing";

    if (wantAuth) {
      tasks.push((async () => {
        const { data: auth, error } = await (context.supabase as any).rpc("platform_auth_log", {
          _limit: limit, _before: before, _actions: authActionsFor(filter), _search: search || null,
        });
        if (error) { if (isMissing(error)) { missing.push("auth"); return; } throw readRefused(error, "getPlatformUserLog"); }
        const list = (auth ?? []) as AuthLogEntry[];
        if (list.length >= limit) full = true;
        for (const e of list) rows.push(authRow(e));
      })());
    }
    if (wantInvites) {
      tasks.push((async () => {
        const cols = "id, email, role, status, created_at, accepted_at, invited_by, organization_id";
        let sent = admin.from("org_invites").select(cols).order("created_at", { ascending: false }).limit(window);
        let acc = admin.from("org_invites").select(cols).not("accepted_at", "is", null).order("accepted_at", { ascending: false }).limit(window);
        if (before) { sent = sent.lt("created_at", before); acc = acc.lt("accepted_at", before); }
        if (search) { sent = sent.ilike("email", `%${search.replace(/[\\%_]/g, "\\$&")}%`); acc = acc.ilike("email", `%${search.replace(/[\\%_]/g, "\\$&")}%`); }
        const [s, a] = await Promise.all([sent, acc]);
        if (s.error) throw readRefused(s.error, "getPlatformUserLog");
        if (a.error) throw readRefused(a.error, "getPlatformUserLog");
        if ((s.data ?? []).length >= window || (a.data ?? []).length >= window) full = true;
        const seen = new Map<string, any>();
        for (const r of [...(s.data ?? []), ...(a.data ?? [])]) seen.set(r.id, r);
        for (const r of seen.values()) {
          want([r.invited_by]); orgIds.add(r.organization_id);
          resolve.push(() => {
            for (const row of inviteRows(r, r.invited_by ? emails.get(r.invited_by) || null : null, orgNames.get(r.organization_id) ?? null)) {
              if ((!before || row.at < before)) rows.push(row);
            }
          });
        }
      })());
    }
    if (wantRoles) {
      tasks.push((async () => {
        let q = admin.from("user_role_changes").select("id, organization_id, user_id, old_role, new_role, changed_by, changed_at")
          .order("changed_at", { ascending: false }).limit(window);
        if (before) q = q.lt("changed_at", before);
        const { data: list, error } = await q;
        if (error) { if (isMissing(error)) { missing.push("roles"); return; } throw readRefused(error, "getPlatformUserLog"); }
        if ((list ?? []).length >= window) full = true;
        for (const r of list ?? []) {
          want([r.user_id, r.changed_by]); orgIds.add(r.organization_id);
          resolve.push(() => rows.push({
            id: `role:${r.id}`, at: r.changed_at, kind: "role",
            who: r.changed_by ? emails.get(r.changed_by) || "A teammate" : "The system",
            org: orgNames.get(r.organization_id) ?? null,
            description: `${emails.get(r.user_id) || "A teammate"}: ${roleWords(r.old_role, r.new_role)}`,
          }));
        }
      })());
    }
    if (wantAdmin) {
      tasks.push((async () => {
        let q = admin.from("platform_admin_audit").select("id, actor_user_id, organization_id, action, created_at")
          .order("created_at", { ascending: false }).limit(window);
        if (filter === "billing") q = q.eq("action", "billing_status_change");
        if (filter === "admin") q = q.neq("action", "billing_status_change");
        if (before) q = q.lt("created_at", before);
        const { data: list, error } = await q;
        if (error) throw readRefused(error, "getPlatformUserLog");
        if ((list ?? []).length >= window) full = true;
        for (const r of list ?? []) {
          want([r.actor_user_id]); if (r.organization_id) orgIds.add(r.organization_id);
          resolve.push(() => rows.push(adminRow(r, r.actor_user_id ? emails.get(r.actor_user_id) || null : null,
            r.organization_id ? orgNames.get(r.organization_id) ?? null : null)));
        }
      })());
    }
    if (wantStripe) {
      tasks.push((async () => {
        // Id, type, time and whether it failed. Never the payload.
        let q = admin.from("platform_stripe_events").select("id, type, received_at, error")
          .order("received_at", { ascending: false }).limit(window);
        if (before) q = q.lt("received_at", before);
        const { data: list, error } = await q;
        if (error) throw readRefused(error, "getPlatformUserLog");
        if ((list ?? []).length >= window) full = true;
        for (const e of list ?? []) resolve.push(() => rows.push(stripeRow(e)));
      })());
    }
    await Promise.all(tasks);

    await Promise.all([
      orgIds.size
        ? admin.from("organizations").select("id, name").in("id", [...orgIds]).then((r: any) => {
            for (const o of r.data ?? []) orgNames.set(o.id, o.name);
          })
        : Promise.resolve(),
      // The auth admin API has no bulk lookup; a capped parallel fetch, as the Audit page does.
      Promise.all([...emails.keys()].slice(0, 50).map(async (uid) => {
        try {
          const { data: u } = await admin.auth.admin.getUserById(uid);
          if (u?.user?.email) emails.set(uid, u.user.email);
        } catch { /* a removed account stays unnamed */ }
      })),
    ]);
    resolve.forEach((f) => f());

    const wanted = search ? rows.filter((r) => rowMatches(r, search)) : rows;
    return { ...mergeLog(wanted, limit, full), missing };
    }));
