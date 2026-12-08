/* eslint-disable @typescript-eslint/no-explicit-any -- the admin client, loosely typed as elsewhere */
// One page of `platform_admin_audit`, newest first (#1129 item 8).
//
// The caller has already checked that the reader is a platform admin.
//
// The search runs here, not in the browser: a filter over only the loaded page
// would answer "no matches" about an event that is one page further back. It is
// the same `auditRowMatches` as before, applied after names are resolved.

import { auditRowMatches } from "@/lib/platform-audit";

export const AUDIT_PAGE_SIZE = 50;
/** Rows read per round while searching. Under PostgREST's 1000-row cap. */
export const AUDIT_SCAN_CHUNK = 500;
/** Rows one request will search before handing back a cursor to continue. */
export const AUDIT_SCAN_LIMIT = 2000;
const ACCOUNT_PAGE_SIZE = 1000;
const ACCOUNT_PAGE_LIMIT = 50;

export type AuditCursor = { createdAt: string; id: string };

export type PlatformAuditRow = {
  id: string;
  actor_user_id: string | null;
  actor_email: string | null;
  organization_id: string | null;
  organization_name: string | null;
  action: string;
  before_json: any;
  after_json: any;
  created_at: string;
};

export type AuditPageInput = {
  search?: string;
  /** Inclusive lower bound, an instant. */
  from?: string;
  /** Exclusive upper bound, an instant. */
  until?: string;
  cursor?: AuditCursor;
};

export type PlatformAuditPage = { rows: PlatformAuditRow[]; nextCursor: AuditCursor | null };

/**
 * Actor emails by id, from the auth admin account LIST: one call covers every
 * actor on a page. There is no lookup by a set of ids, and no table holds the
 * address. Pages already read are kept for the rest of the request.
 *
 * Only if the list cannot be read (#446, #767: one bad account row fails the
 * whole call) are the still-unknown ids asked for one at a time.
 */
function emailResolver(admin: any) {
  const known = new Map<string, string | null>();
  let page = 1;
  let exhausted = false;
  let listFailed = false;

  return async (ids: string[]) => {
    const unknown = () => ids.filter((id) => !known.has(id));
    while (!exhausted && !listFailed && page <= ACCOUNT_PAGE_LIMIT && unknown().length) {
      try {
        const { data, error } = await admin.auth.admin.listUsers({
          page,
          perPage: ACCOUNT_PAGE_SIZE,
        });
        if (error) throw new Error(error.message);
        const users = data?.users ?? [];
        for (const u of users) known.set(u.id, u.email ?? null);
        exhausted = users.length < ACCOUNT_PAGE_SIZE;
        page += 1;
      } catch (e) {
        listFailed = true;
        console.warn(`[platform audit] listUsers page ${page} failed: ${(e as Error).message}`);
      }
    }
    // A fully read list that lacks an id means the account is gone.
    if (!exhausted) {
      await Promise.all(
        unknown().map(async (id) => {
          try {
            const { data } = await admin.auth.admin.getUserById(id);
            known.set(id, data?.user?.email ?? null);
          } catch {
            known.set(id, null);
          }
        }),
      );
    }
    return known;
  };
}

export async function readAuditPage(admin: any, input: AuditPageInput): Promise<PlatformAuditPage> {
  const search = input.search?.trim() ?? "";
  const lookUpEmails = emailResolver(admin);
  const orgNames = new Map<string, string>();

  const readRows = async (after: AuditCursor | undefined, limit: number) => {
    let q = admin
      .from("platform_admin_audit")
      .select("id, actor_user_id, organization_id, action, before_json, after_json, created_at")
      .order("created_at", { ascending: false })
      // Rows written in one statement share a timestamp; the id keeps the order total.
      .order("id", { ascending: false })
      .limit(limit);
    if (input.from) q = q.gte("created_at", input.from);
    if (input.until) q = q.lt("created_at", input.until);
    if (after) {
      // Both values are validated (timestamp, uuid) before they reach this string.
      q = q.or(
        `created_at.lt."${after.createdAt}",and(created_at.eq."${after.createdAt}",id.lt."${after.id}")`,
      );
    }
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return (data ?? []) as any[];
  };

  const named = async (audit: any[]): Promise<PlatformAuditRow[]> => {
    const orgIds = [...new Set(audit.map((r) => r.organization_id).filter(Boolean))].filter(
      (id) => !orgNames.has(id),
    );
    const actorIds = [...new Set(audit.map((r) => r.actor_user_id).filter(Boolean))] as string[];
    const [orgs, emails] = await Promise.all([
      orgIds.length
        ? admin.from("organizations").select("id, name").in("id", orgIds)
        : Promise.resolve({ data: [], error: null }),
      lookUpEmails(actorIds),
    ]);
    if (orgs.error) throw new Error(orgs.error.message);
    for (const o of orgs.data ?? []) orgNames.set(o.id, o.name);

    return audit.map((r) => ({
      id: r.id,
      actor_user_id: r.actor_user_id,
      // Null on a webhook-written row; the label falls back in the UI.
      actor_email: r.actor_user_id ? (emails.get(r.actor_user_id) ?? null) : null,
      organization_id: r.organization_id,
      organization_name: r.organization_id ? (orgNames.get(r.organization_id) ?? null) : null,
      action: r.action,
      before_json: r.before_json,
      after_json: r.after_json,
      created_at: r.created_at,
    }));
  };

  const cursorAt = (r: { created_at: string; id: string }): AuditCursor => ({
    createdAt: r.created_at,
    id: r.id,
  });

  if (!search) {
    // One extra row says whether anything older exists.
    const audit = await readRows(input.cursor, AUDIT_PAGE_SIZE + 1);
    const rows = await named(audit.slice(0, AUDIT_PAGE_SIZE));
    return {
      rows,
      nextCursor: audit.length > AUDIT_PAGE_SIZE ? cursorAt(rows[rows.length - 1]) : null,
    };
  }

  const matches: PlatformAuditRow[] = [];
  let after = input.cursor;
  for (let scanned = 0; scanned < AUDIT_SCAN_LIMIT; scanned += AUDIT_SCAN_CHUNK) {
    const audit = await readRows(after, AUDIT_SCAN_CHUNK);
    const rows = await named(audit);
    for (let i = 0; i < rows.length; i++) {
      if (!auditRowMatches(rows[i], search)) continue;
      matches.push(rows[i]);
      if (matches.length === AUDIT_PAGE_SIZE) {
        const more = i < rows.length - 1 || audit.length === AUDIT_SCAN_CHUNK;
        return { rows: matches, nextCursor: more ? cursorAt(rows[i]) : null };
      }
    }
    if (audit.length < AUDIT_SCAN_CHUNK) return { rows: matches, nextCursor: null };
    after = cursorAt(audit[audit.length - 1]);
  }
  return { rows: matches, nextCursor: after ?? null };
}
