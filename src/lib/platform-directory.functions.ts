import { createServerFn } from "@tanstack/react-start";
import { writeNotSaved, readRefused } from "@/lib/error-tag";
import { USER_MESSAGES, userActionFailed, emailChangeFailed, phoneChangeFailed } from "@/lib/platform-user-messages";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

async function assertAdmin(supabase: any, userId: string) {
  const { data, error } = await supabase.rpc("is_platform_admin", { _user_id: userId });
  if (error) throw writeNotSaved(error, "assertAdmin");
  if (!data) throw new Error("Forbidden");
}

async function audit(
  supabaseAdmin: any,
  actor_user_id: string,
  organization_id: string | null,
  action: string,
  before_json: any,
  after_json: any,
) {
  try {
    await supabaseAdmin.from("platform_admin_audit").insert({
      actor_user_id, organization_id, action, before_json, after_json,
    });
  } catch { /* audit best-effort */ }
}

// ─────────── Announcements ───────────

export type AnnouncementRow = {
  id: string;
  title: string;
  body: string;
  severity: string;
  audience: string;
  starts_at: string | null;
  ends_at: string | null;
  send_email: boolean;
  email_sent_at: string | null;
  created_by: string | null;
  created_at: string;
};

export const listAnnouncements = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { data, error } = await context.supabase
      .from("platform_announcements")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) throw readRefused(error, "listAnnouncements");
    return { rows: (data ?? []) as AnnouncementRow[] };
  });

const createAnnouncementSchema = z.object({
  title: z.string().min(2).max(200),
  body: z.string().min(2).max(5000),
  severity: z.enum(["info", "success", "warning", "critical"]).default("info"),
  audience: z.enum(["all", "active", "trialing", "past_due", "admins"]).default("all"),
  starts_at: z.string().nullable().optional(),
  ends_at: z.string().nullable().optional(),
  send_email: z.boolean().default(false),
});

export const createAnnouncement = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => createAnnouncementSchema.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: row, error } = await supabaseAdmin
      .from("platform_announcements")
      .insert({
        title: data.title,
        body: data.body,
        severity: data.severity,
        audience: data.audience,
        starts_at: data.starts_at ?? undefined,
        ends_at: data.ends_at ?? undefined,
        send_email: data.send_email,
        created_by: context.userId,
      })
      .select("id")
      .single();
    if (error) throw writeNotSaved(error, "createAnnouncement");

    try {
      await supabaseAdmin.from("platform_admin_audit").insert({
        actor_user_id: context.userId,
        organization_id: null,
        action: "create_announcement",
        after_json: { id: row.id, title: data.title, audience: data.audience, severity: data.severity },
      });
    } catch {}
    return { id: row.id };
  });

// The caller `/hooks/announcement-emails` never had.
//
// An announcement created with "Also send email" on was emailed to nobody,
// because the only thing that sends is a cron endpoint no scheduler targets.
// Rather than schedule platform-wide outbound mail — the owner's call, not a
// cleanup task — a platform admin sends each announcement deliberately. Same
// code path a future scheduler would use, and the per-recipient idempotency key
// means having both is safe.
export const sendAnnouncementEmails = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { sendPendingAnnouncementEmails } = await import("@/lib/announcement-emails.server");
    const result = await sendPendingAnnouncementEmails(data.id);

    // Audited like every other platform action that reaches outside the
    // product. Sending mail to every tenant is not something that should be
    // reconstructable only from the email log.
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      await supabaseAdmin.from("platform_admin_audit").insert({
        actor_user_id: context.userId,
        organization_id: null,
        action: "send_announcement_emails",
        after_json: result as any,
      });
    } catch {
      /* the mail is already queued; an audit failure must not look like a
         send failure and prompt someone to press it again */
    }

    // `sent` distinguishes "nothing was due" from "we mailed nobody", which
    // are different problems and were previously the same silence.
    const first = result.summary[0];
    return {
      ok: true as const,
      found: result.processed,
      recipients: first?.recipients ?? 0,
      enqueued: first?.enqueued ?? 0,
      skipped: first?.skipped ?? null,
    };
  });

export const deleteAnnouncement = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("platform_announcements").delete().eq("id", data.id);
    if (error) throw writeNotSaved(error, "deleteAnnouncement");
    try {
      await supabaseAdmin.from("platform_admin_audit").insert({
        actor_user_id: context.userId,
        organization_id: null,
        action: "delete_announcement",
        before_json: { id: data.id },
      });
    } catch {}
    return { ok: true };
  });

// ─────────── Global user directory ───────────
//
// ── WHAT THE DATA LAYER ACTUALLY PERMITS ──────────────────────────────────
//
// There is no email anywhere in `public`. `user_roles` holds (user_id,
// organization_id, role) and nothing else; there is no profiles table, no
// members view, no copy of `auth.users` we are allowed to join to. The only
// way this app can turn a user id into an email address is the auth admin
// API, and that API offers exactly two shapes:
//
//   getUserById(id)                  one account, one HTTP round trip
//   listUsers({ page, perPage })     a page of accounts, no filter argument
//
// `PageParams` in @supabase/auth-js is `{ page?, perPage? }`. There is no
// `filter`, no `email=eq.…`, no ordering. So "search the directory by email
// in the database" is not reachable from here at all, and anything that
// claims to is filtering a set it has already fetched.
//
// That is exactly what the previous version did, and why a person past the
// cap could not be found: it read `user_roles`, sliced the first `limit` user
// ids, spent one `getUserById` per id, and THEN applied `search` to the rows
// it happened to have. `organization_id` and `role` filtered before the slice
// so they could reach the whole directory; `search` could only ever narrow
// the first 150 rows, and user 151 did not exist as far as the console was
// concerned.
//
// ── SO THE CAP MOVED OFF THE POPULATION AND ONTO THE PAGE ─────────────────
//
// The directory is now assembled in full before anything is narrowed:
//
//   1. every `user_roles` row matching the org/role filters, read in chunks
//      of 1000 with `.range()` (the old `.limit(2000)` was a silent cap of
//      its own — 2000 role rows, no message, no way to know you had hit it);
//   2. every auth account, read with `listUsers` a page at a time, so email
//      costs one round trip per THOUSAND users instead of one per user. For
//      any directory bigger than a page this is cheaper than the old code was
//      for a single screenful, which is what makes the full scan affordable;
//   3. search and sort over that whole set, and only then slice one page.
//
// Search runs before the slice and over the complete population, so it can
// reach anybody in the directory. Paging walks whatever the search left.
//
// ── WHAT IT DOES NOT COVER, AND SAYS SO ───────────────────────────────────
//
// Both scans have ceilings, because an unbounded loop against a paginated API
// is its own outage. When a ceiling is hit the answer is incomplete, and the
// response says which scan ran short and how far it got — `scan` is returned
// on every call and the screen renders it. A capped result that looks like a
// complete one is the fault this whole change is about; it would be a poor
// trade to close it at the top and reopen it at the bottom.
//
// ── ACCOUNTS WITH NO BUSINESS ARE LISTED TOO (#765, 2026-11-09) ───────────
//
// Until then the population was "users with an organization membership", and
// an account with no `user_roles` row was only counted (`unattached`). That
// hid exactly the account support needed to find: Detroit Doo Disposal's
// removed teammate, whose address could not sign in, reset, or sign up, could
// not be searched for here or sent a reset from here. Nine more orphaned
// accounts were in the same place.
//
// So with no org/role filter the account scan runs to the end of
// `auth.users`, and every account with no membership is a row of its own,
// `no_business: true`, labelled "No business" (or "Platform admin" for the
// accounts that hold no role by design). Under an org or role filter nothing
// changes: an account with no business cannot match one. Member rows are
// built exactly as before.

export type PlatformUserRow = {
  user_id: string;
  email: string | null;
  last_sign_in_at: string | null;
  created_at: string | null;
  organizations: Array<{ id: string; name: string; role: string }>;
  /** An account with no organization membership at all (#765). */
  no_business?: boolean;
  /** Holds no membership by design: a platform admin. */
  platform_admin?: boolean;
};

/** How much of the directory each scan actually managed to read. */
export type DirectoryScan = {
  /** `user_roles` rows read. */
  membershipRows: number;
  /** False when the membership scan hit its ceiling — rows exist that we did not read. */
  membershipsComplete: boolean;
  /** Auth accounts read (whole-directory scan plus any per-user fallbacks). */
  accounts: number;
  /** False when we could not resolve an email for every member of the directory. */
  accountsComplete: boolean;
  /**
   * Accounts that exist in `auth.users` and hold NO role in any organization —
   * abandoned signups, and platform admins, who have zero `user_roles` rows by
   * design. They are not rows on this page and never were; this is the count of
   * what the page is not showing you.
   *
   * `null` means "not answerable from what this request read", NOT zero, and the
   * screen must say nothing rather than say none. Three ways to get there: the
   * account scan stopped early (above ACCOUNT_PAGE_SIZE accounts it only pages
   * far enough to resolve the members it needs), the membership scan hit its
   * ceiling so the member count itself is short, or an org/role filter is
   * applied — under a filter `memberIds` is the FILTERED population, and
   * subtracting it would report every member the filter excluded as unattached.
   */
  unattached: number | null;
  /** Accounts skipped because GoTrue cannot read their NULL token columns
   *  (#767). Each is a data repair, not something this page can fix. */
  unreadableAccounts?: number;
};

/**
 * How many accounts hold no membership — or `null` when this request did not
 * read enough to know.
 *
 * Pulled out as a function because every one of the three null cases is a way
 * to report a confidently wrong number, and a condition buried in a JSX-bound
 * handler is a condition nobody tests. Returning 0 where the answer is unknown
 * would be the same fault this file's header is about: a capped result wearing
 * the face of a complete one.
 */
export function unattachedCount(input: {
  /** The account scan reached the end of `auth.users`. */
  exhausted: boolean;
  /** The membership scan did not hit its ceiling. */
  membershipsComplete: boolean;
  /** An org or role filter is applied, so `members` is a SUBSET of all members
   *  and subtracting it would report the excluded ones as unattached. */
  filtered: boolean;
  /** Accounts seen. */
  accounts: number;
  /** Distinct users holding at least one role. */
  members: number;
}): number | null {
  if (!input.exhausted || !input.membershipsComplete || input.filtered) return null;
  return Math.max(0, input.accounts - input.members);
}

export type PlatformUsersPage = {
  rows: PlatformUserRow[];
  /** Users matching the current filters and search across the WHOLE directory, not this page. */
  total: number;
  /** The offset actually used — clamped, so it is never past the end of `total`. */
  offset: number;
  limit: number;
  scan: DirectoryScan;
};

// PostgREST's own default ceiling is 1000 rows per request; asking for more in
// one call just gets silently trimmed, which is the thing we are here to stop.
const MEMBERSHIP_CHUNK = 1000;
const MAX_MEMBERSHIP_ROWS = 100_000;
// GoTrue's admin list endpoint tops out at 1000 per page in a default install.
const ACCOUNT_PAGE_SIZE = 1000;
const MAX_ACCOUNT_PAGES = 50;
// Above this many members we keep paging the account list; below it, one
// getUserById per unresolved member is the cheaper of the two.
const MAX_DIRECT_LOOKUPS = 2000;
const LOOKUP_CONCURRENCY = 20;
/** Extra listUsers calls allowed to isolate NULL-token rows (#767): about
 *  twenty per bad row at ACCOUNT_PAGE_SIZE 1000. */
const MAX_BISECT_CALLS = 200;

type MembershipRow = { user_id: string; role: string; organization_id: string | null };

/**
 * Every `user_roles` row matching the org/role filters, in chunks, in a stable
 * order. `.range()` needs a total order or two chunks can overlap and drop a
 * row between them, so it orders by (user_id, id) — `id` is the primary key,
 * which makes the order total whatever else collides.
 */
export async function loadMemberships(
  supabaseAdmin: any,
  filters: { organization_id?: string; role?: string },
): Promise<{ rows: MembershipRow[]; complete: boolean }> {
  const rows: MembershipRow[] = [];
  for (let from = 0; from < MAX_MEMBERSHIP_ROWS; from += MEMBERSHIP_CHUNK) {
    let q = supabaseAdmin
      .from("user_roles")
      .select("id, user_id, role, organization_id")
      .order("user_id", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + MEMBERSHIP_CHUNK - 1);
    if (filters.organization_id) q = q.eq("organization_id", filters.organization_id);
    if (filters.role) q = q.eq("role", filters.role);
    const { data, error } = await q;
    if (error) throw readRefused(error, "loadMemberships");
    const batch = (data ?? []) as MembershipRow[];
    rows.push(...batch);
    if (batch.length < MEMBERSHIP_CHUNK) return { rows, complete: true };
  }
  return { rows, complete: false };
}

/** Platform admins hold no membership by design; the directory labels them
 *  as such rather than as "No business". A failed read labels nobody. */
async function loadPlatformAdminIds(supabaseAdmin: any): Promise<Set<string>> {
  try {
    const { data, error } = await supabaseAdmin.from("platform_admins").select("user_id");
    if (error) return new Set();
    return new Set(((data ?? []) as Array<{ user_id: string }>).map((r) => r.user_id));
  } catch {
    return new Set();
  }
}

/** Organization names for the ids we actually have, in `.in()`-sized batches. */
async function loadOrgNames(supabaseAdmin: any, orgIds: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (let i = 0; i < orgIds.length; i += 200) {
    const slice = orgIds.slice(i, i + 200);
    if (!slice.length) break;
    const { data, error } = await supabaseAdmin
      .from("organizations")
      .select("id, name")
      .in("id", slice);
    if (error) throw readRefused(error, "loadOrgNames");
    for (const o of (data ?? []) as Array<{ id: string; name: string }>) names.set(o.id, o.name);
  }
  return names;
}

export type AccountInfo = {
  email: string | null;
  /** user_metadata full_name / name, when the person stored one. */
  name?: string | null;
  last_sign_in_at: string | null;
  created_at: string | null;
};

const accountInfo = (u: any): AccountInfo => ({
  email: u.email ?? null,
  name: u.user_metadata?.full_name ?? u.user_metadata?.name ?? null,
  last_sign_in_at: u.last_sign_in_at ?? null,
  created_at: u.created_at ?? null,
});

/**
 * Emails, sign-in and creation times for every member of the directory.
 *
 * Strategy is decided by one probe page rather than guessed. If the whole auth
 * user table fits in a page we already have everything after one round trip.
 * If it does not, a directory small enough to look up member by member is
 * cheaper that way than paging past accounts we have no interest in; a bigger
 * one keeps paging. `complete` is false only if we finish still missing an
 * email for somebody the caller is going to be shown.
 *
 * Exported because that last sentence is the whole no-silent-caps promise, and
 * a promise about a loop with two ceilings in it should be exercised rather
 * than described.
 */
export async function loadAccounts(
  supabaseAdmin: any,
  memberIds: string[],
  /** Read every account, not only enough to resolve the members: the
   *  unfiltered directory lists the accounts that have no business (#765). */
  opts: { wholeDirectory?: boolean } = {},
): Promise<{
  byId: Map<string, AccountInfo>;
  accounts: number;
  complete: boolean;
  /** True when the whole-directory scan reached the end of `auth.users`, so
   *  `byId` holds EVERY account and not just the ones we went looking for.
   *  Returned because "how many accounts exist" is only answerable then — see
   *  `unattached` on DirectoryScan. */
  exhausted: boolean;
  /** Accounts GoTrue could not read at all because of NULL token columns
   *  (#767). They are skipped, not fatal; the screen reports the count. */
  unreadable: number;
}> {
  const byId = new Map<string, AccountInfo>();
  let scannedPages = 0;
  let exhausted = false;
  let unreadable = 0;
  let bisectCalls = 0;

  // One window of `auth.users`, returned as how many SLOTS it covered (rows
  // read plus rows GoTrue could not read), so callers' "short page means the
  // end" arithmetic is unchanged.
  //
  // #767: a single row with a NULL token column makes GoTrue answer the
  // whole page with a 500 Scan error. Rather than lose every account on that
  // page — which is how an orphaned owner became unfindable — re-read the
  // window in smaller pieces until the bad rows are isolated at perPage 1,
  // count them, and keep everything else. Only for that exact error, and only
  // within MAX_BISECT_CALLS; anything else still throws to the #446 fallback.
  const readWindow = async ({
    page,
    perPage,
  }: {
    page: number;
    perPage: number;
  }): Promise<number> => {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage });
    if (!error) {
      const users = (data?.users ?? []) as any[];
      for (const u of users) byId.set(u.id, accountInfo(u));
      return users.length;
    }
    if (!isNullTokenScanError(error.message)) throw readRefused(error, "loadAccounts");
    if (perPage === 1) {
      unreadable += 1;
      return 1;
    }
    const k = smallestFactor(perPage);
    const size = perPage / k;
    let slots = 0;
    for (let j = 0; j < k; j++) {
      if (++bisectCalls > MAX_BISECT_CALLS) throw readRefused(error, "loadAccounts");
      const n = await readWindow({ page: (page - 1) * k + j + 1, perPage: size });
      slots += n;
      if (n < size) break; // past the end of auth.users
    }
    return slots;
  };

  const readPage = async (page: number) => {
    const n = await readWindow({ page, perPage: ACCOUNT_PAGE_SIZE });
    scannedPages += 1;
    return n;
  };

  // The list endpoint is one all-or-nothing call: a single account it cannot
  // serialize, or any hiccup in the auth admin API, fails the whole page. The
  // tenant screen never calls it (one getUserById per member, failures
  // swallowed), which is how a tenant could show its users while this
  // directory showed none (#446). A failed listing is therefore not a failed
  // directory: the memberships are already in hand, so fall through to the
  // per-member lookups below and let `complete` report anything they miss.
  let listFailed = false;
  const tryReadPage = async (page: number) => {
    try {
      return await readPage(page);
    } catch (e) {
      listFailed = true;
      console.warn(`[platform directory] listUsers page ${page} failed: ${(e as Error).message}`);
      return null;
    }
  };

  const firstPage = await tryReadPage(1);
  exhausted = firstPage !== null && firstPage < ACCOUNT_PAGE_SIZE;

  const stillMissing = () => memberIds.filter((id) => !byId.has(id));

  if (!listFailed && !exhausted && (opts.wholeDirectory || memberIds.length > MAX_DIRECT_LOOKUPS)) {
    while (!exhausted && scannedPages < MAX_ACCOUNT_PAGES) {
      const n = await tryReadPage(scannedPages + 1);
      if (n === null) break;
      exhausted = n < ACCOUNT_PAGE_SIZE;
    }
  }

  let missing = stillMissing();
  if (missing.length && missing.length <= MAX_DIRECT_LOOKUPS) {
    for (let i = 0; i < missing.length; i += LOOKUP_CONCURRENCY) {
      await Promise.all(
        missing.slice(i, i + LOOKUP_CONCURRENCY).map(async (uid) => {
          try {
            const { data: u } = await supabaseAdmin.auth.admin.getUserById(uid);
            if (u?.user) byId.set(uid, accountInfo(u.user));
          } catch {
            /* one unreadable account must not blank the page; it shows as an id
               and `complete` goes false below, which the screen reports. */
          }
        }),
      );
    }
    missing = stillMissing();
  }

  if (unreadable) {
    console.warn(
      `[platform directory] ${unreadable} account(s) skipped: NULL token columns in auth.users (#767)`,
    );
  }
  return { byId, accounts: byId.size, complete: missing.length === 0, exhausted, unreadable };
}

/**
 * GoTrue's answer when an `auth.users` row has NULL in a token column it scans
 * into a Go string (confirmation_token, recovery_token, email_change_token_new,
 * email_change...). Rows inserted with raw SQL instead of the admin API get
 * that way (#767).
 */
export function isNullTokenScanError(message: string | null | undefined): boolean {
  return /Scan error on column .*converting NULL to string is unsupported/i.test(message ?? "");
}

/** What the platform admin is told instead of the Go scan error. */
export function nullTokenAccountMessage(): string {
  return (
    "The auth service cannot read this account: its row in auth.users has empty " +
    "(NULL) token fields, usually from a SQL seed. It needs a data repair (#767)."
  );
}

function smallestFactor(n: number): number {
  for (let f = 2; f * f <= n; f++) if (n % f === 0) return f;
  return n;
}

/** What the directory calls an account with no membership. Searching for it
 *  lists them all. */
export const NO_BUSINESS_LABEL = "No business";

/** Case-insensitive match on email, user id, any organization name, or the
 *  "No business" label. */
export function matchesDirectorySearch(row: PlatformUserRow, search: string): boolean {
  const s = search.toLowerCase().trim();
  if (!s) return true;
  return (
    (row.no_business === true && !row.platform_admin && NO_BUSINESS_LABEL.toLowerCase().includes(s)) ||
    (row.email ?? "").toLowerCase().includes(s) ||
    row.user_id.toLowerCase().includes(s) ||
    row.organizations.some((o) => o.name.toLowerCase().includes(s))
  );
}

/** Alphabetical by email, ids last, user id as the tiebreak. */
function compareDirectoryRows(a: PlatformUserRow, b: PlatformUserRow): number {
  const ae = a.email?.toLowerCase() ?? "";
  const be = b.email?.toLowerCase() ?? "";
  if (ae !== be) {
    if (!ae) return 1;
    if (!be) return -1;
    return ae < be ? -1 : 1;
  }
  return a.user_id < b.user_id ? -1 : a.user_id > b.user_id ? 1 : 0;
}

/**
 * Narrow, order, then take one page — in that order, which is the whole point.
 *
 * Exported and pure so the ordering can be tested for what it is: searching a
 * directory of four hundred for the four-hundredth person has to find them,
 * and it only does if the filter runs over the whole set and the slice runs
 * last. Doing it the other way round type-checks, reads fine, and is the bug.
 *
 * The offset is clamped to the last page that exists, so narrowing a search
 * while on page nine lands on the last page of the new result rather than on
 * an empty one that looks like "no matches".
 */
export function selectDirectoryPage(
  all: PlatformUserRow[],
  opts: { search?: string | null; offset: number; limit: number },
): { rows: PlatformUserRow[]; total: number; offset: number } {
  const search = opts.search?.trim() ?? "";
  const matched = search ? all.filter((r) => matchesDirectorySearch(r, search)) : all.slice();
  matched.sort(compareDirectoryRows);

  const limit = Math.max(1, opts.limit);
  const total = matched.length;
  const lastPageStart = total === 0 ? 0 : Math.floor((total - 1) / limit) * limit;
  const offset = Math.min(Math.max(0, opts.offset), lastPageStart);

  return { rows: matched.slice(offset, offset + limit), total, offset };
}

const listUsersSchema = z.object({
  search: z.string().max(200).optional(),
  role: z.enum(["owner", "office_manager", "dispatcher", "tech"]).optional(),
  organization_id: z.string().uuid().optional(),
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).default(0),
});

export const listPlatformUsers = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => listUsersSchema.parse(d ?? {}))
  .handler(async ({ data, context }): Promise<PlatformUsersPage> => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // org/role filter in the query, so they narrow the population itself.
    const memberships = await loadMemberships(supabaseAdmin, {
      organization_id: data.organization_id,
      role: data.role,
    });

    const memberIds = Array.from(new Set(memberships.rows.map((r) => r.user_id)));
    const orgIds = Array.from(
      new Set(memberships.rows.map((r) => r.organization_id).filter(Boolean)),
    ) as string[];

    // Unfiltered, the directory is every account (#765), so the scan reads to
    // the end of auth.users even when there are no members at all.
    const filtered = Boolean(data.organization_id || data.role);
    const [orgName, accounts, platformAdmins] = await Promise.all([
      loadOrgNames(supabaseAdmin, orgIds),
      memberIds.length || !filtered
        ? loadAccounts(supabaseAdmin, memberIds, { wholeDirectory: !filtered })
        : Promise.resolve({
            byId: new Map<string, AccountInfo>(),
            accounts: 0,
            complete: true,
            exhausted: false,
            unreadable: 0,
          }),
      filtered ? Promise.resolve(new Set<string>()) : loadPlatformAdminIds(supabaseAdmin),
    ]);

    const orgsByUser = new Map<string, PlatformUserRow["organizations"]>();
    for (const r of memberships.rows) {
      const list = orgsByUser.get(r.user_id) ?? [];
      if (r.organization_id) {
        list.push({
          id: r.organization_id,
          name: orgName.get(r.organization_id) ?? "-",
          role: r.role,
        });
      }
      orgsByUser.set(r.user_id, list);
    }

    const all: PlatformUserRow[] = memberIds.map((uid) => {
      const info = accounts.byId.get(uid);
      return {
        user_id: uid,
        email: info?.email ?? null,
        last_sign_in_at: info?.last_sign_in_at ?? null,
        created_at: info?.created_at ?? null,
        organizations: orgsByUser.get(uid) ?? [],
      };
    });

    // Every account the scan read that holds no membership, as a row (#765).
    // Never under a filter: an account with no business matches no org/role.
    if (!filtered) {
      const members = new Set(memberIds);
      for (const [uid, info] of accounts.byId) {
        if (members.has(uid)) continue;
        all.push({
          user_id: uid,
          email: info.email,
          last_sign_in_at: info.last_sign_in_at,
          created_at: info.created_at,
          organizations: [],
          no_business: true,
          platform_admin: platformAdmins.has(uid),
        });
      }
    }

    const page = selectDirectoryPage(all, {
      search: data.search,
      offset: data.offset,
      limit: data.limit,
    });

    return {
      rows: page.rows,
      total: page.total,
      offset: page.offset,
      limit: data.limit,
      scan: {
        membershipRows: memberships.rows.length,
        membershipsComplete: memberships.complete,
        accounts: accounts.accounts,
        accountsComplete: accounts.complete,
        unreadableAccounts: accounts.unreadable,
        unattached: unattachedCount({
          exhausted: accounts.exhausted,
          membershipsComplete: memberships.complete,
          filtered,
          accounts: accounts.byId.size,
          members: memberIds.length,
        }),
      },
    };
  });

// ─────────── User detail + auth admin actions ───────────
// All platform-admin gated, audit-logged, and executed with
// supabaseAdmin.auth.admin.* (service role) — never the caller's session.

const userIdSchema = z.object({ userId: z.string().uuid() });

export type PlatformUserDetail = {
  user_id: string;
  email: string | null;
  phone: string | null;
  created_at: string | null;
  last_sign_in_at: string | null;
  email_confirmed_at: string | null;
  organizations: Array<{ id: string; name: string; role: string }>;
  mfa_factors: Array<{
    id: string;
    factor_type: string;
    friendly_name: string | null;
    status: string;
    created_at: string | null;
  }>;
};

export const getPlatformUserDetail = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => userIdSchema.parse(d))
  .handler(async ({ data, context }): Promise<PlatformUserDetail> => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const [{ data: userRes, error: userErr }, factorsRes, rolesRes] = await Promise.all([
      supabaseAdmin.auth.admin.getUserById(data.userId),
      supabaseAdmin.auth.admin.mfa.listFactors({ userId: data.userId }),
      supabaseAdmin.from("user_roles").select("organization_id, role").eq("user_id", data.userId),
    ]);
    if (userErr) {
      throw new Error(
        isNullTokenScanError(userErr.message) ? nullTokenAccountMessage() : userErr.message,
      );
    }
    const user = userRes.user;
    if (!user) throw new Error("User not found");

    const orgIds = Array.from(
      new Set((rolesRes.data ?? []).map((r) => r.organization_id).filter(Boolean)),
    ) as string[];
    const { data: orgs } = orgIds.length
      ? await supabaseAdmin.from("organizations").select("id, name").in("id", orgIds)
      : { data: [] as { id: string; name: string }[] };
    const orgName = new Map((orgs ?? []).map((o) => [o.id, o.name] as const));

    return {
      user_id: user.id,
      email: user.email ?? null,
      phone: user.phone || null,
      created_at: user.created_at ?? null,
      last_sign_in_at: user.last_sign_in_at ?? null,
      email_confirmed_at: user.email_confirmed_at ?? null,
      organizations: (rolesRes.data ?? [])
        .filter((r) => r.organization_id)
        .map((r) => ({
          id: r.organization_id as string,
          name: orgName.get(r.organization_id as string) ?? "-",
          role: r.role,
        })),
      mfa_factors: (factorsRes.data?.factors ?? []).map((f: any) => ({
        id: f.id,
        factor_type: f.factor_type,
        friendly_name: f.friendly_name ?? null,
        status: f.status,
        created_at: f.created_at ?? null,
      })),
    };
  });

/**
 * Generates a Supabase recovery link for the user and emails it via Resend
 * (the same direct-send pattern the concerns reply / invite emails use).
 * If email isn't configured, the link is returned so the admin can hand it
 * to the user out of band (the UI shows a copy button + a warning).
 */
export const sendPasswordReset = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => userIdSchema.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: userRes, error: userErr } = await supabaseAdmin.auth.admin.getUserById(data.userId);
    if (userErr) throw userActionFailed("sendPasswordReset", userErr, USER_MESSAGES.resetNotSent);
    const email = userRes.user?.email;
    if (!email) throw new Error("This user has no email on file.");

    const { data: linkData, error: linkErr } = await supabaseAdmin.auth.admin.generateLink({
      type: "recovery",
      email,
    });
    // No organization is looked up on this path, on purpose (#765): an account
    // with no business is the one most likely to need a reset from support.
    if (linkErr) throw userActionFailed("sendPasswordReset", linkErr, USER_MESSAGES.resetNotSent);
    const actionLink = linkData.properties?.action_link;
    if (!actionLink) throw new Error(USER_MESSAGES.resetNotSent);

    let delivered = false;
    const resendApiKey = process.env.RESEND_API_KEY;
    if (resendApiKey) {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${resendApiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: "HoundStack <noreply@notify.houndstack.com>",
          to: [email],
          subject: "Reset your HoundStack password",
          html:
            `<p>A password reset was requested for your HoundStack account by platform support.</p>` +
            `<p><a href="${actionLink}">Click here to set a new password</a>. The link expires shortly and can only be used once.</p>` +
            `<p>If you didn't expect this, you can ignore this email — your password is unchanged.</p>`,
          text: `A password reset was requested for your HoundStack account by platform support. Set a new password here: ${actionLink}\n\nIf you didn't expect this, ignore this email.`,
        }),
      });
      if (!res.ok) {
        // The provider's body can quote the address; only the status is logged.
        throw userActionFailed("sendPasswordReset", { status: res.status }, USER_MESSAGES.resetNotSent);
      }
      delivered = true;
    }

    await audit(supabaseAdmin, context.userId, null, "send_password_reset", null, {
      target_user_id: data.userId,
      email,
      delivered_via: delivered ? "email" : "link_returned_to_admin",
    });

    // Only expose the raw link when there's no way to deliver it directly.
    return delivered
      ? { sent: true as const, email }
      : { sent: false as const, email, actionLink };
  });

const updateEmailSchema = z.object({
  userId: z.string().uuid(),
  email: z.string().trim().email().max(254),
});

export const updatePlatformUserEmail = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => updateEmailSchema.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: beforeRes, error: beforeErr } = await supabaseAdmin.auth.admin.getUserById(data.userId);
    if (beforeErr) throw userActionFailed("updatePlatformUserEmail", beforeErr, USER_MESSAGES.emailNotChanged);
    if (!beforeRes.user) throw new Error("User not found");
    const oldEmail = beforeRes.user.email ?? null;

    const { error } = await supabaseAdmin.auth.admin.updateUserById(data.userId, {
      email: data.email,
      email_confirm: true,
    });
    if (error) throw emailChangeFailed(error);

    await audit(
      supabaseAdmin,
      context.userId,
      null,
      "update_user_email",
      { target_user_id: data.userId, email: oldEmail },
      { target_user_id: data.userId, email: data.email },
    );
    return { ok: true };
  });

const updatePhoneSchema = z.object({
  userId: z.string().uuid(),
  // E.164-ish: "+" then 7-15 digits. null clears the phone.
  phone: z
    .string()
    .trim()
    .regex(/^\+[1-9]\d{6,14}$/, "Phone must be E.164, e.g. +15555550123")
    .nullable(),
});

export const updatePlatformUserPhone = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => updatePhoneSchema.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: beforeRes, error: beforeErr } = await supabaseAdmin.auth.admin.getUserById(data.userId);
    if (beforeErr) throw userActionFailed("updatePlatformUserPhone", beforeErr, USER_MESSAGES.phoneNotChanged);
    if (!beforeRes.user) throw new Error("User not found");
    const oldPhone = beforeRes.user.phone || null;

    // GoTrue clears the phone when given an empty string.
    const { error } = await supabaseAdmin.auth.admin.updateUserById(data.userId, {
      phone: data.phone ?? "",
    });
    if (error) throw phoneChangeFailed(error);

    await audit(
      supabaseAdmin,
      context.userId,
      null,
      "update_user_phone",
      { target_user_id: data.userId, phone: oldPhone },
      { target_user_id: data.userId, phone: data.phone },
    );
    return { ok: true };
  });

export const removePlatformUserMfa = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => userIdSchema.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: factorsData, error: listErr } = await supabaseAdmin.auth.admin.mfa.listFactors({
      userId: data.userId,
    });
    if (listErr) throw userActionFailed("removePlatformUserMfa", listErr, USER_MESSAGES.mfaNotRemoved);
    const factors = factorsData?.factors ?? [];

    // Attempt every factor even if one fails, then audit what ACTUALLY
    // happened — throwing mid-loop would leave MFA half-removed with no
    // audit record at all.
    let removed = 0;
    const failures: string[] = [];
    for (const f of factors) {
      const { error } = await supabaseAdmin.auth.admin.mfa.deleteFactor({
        id: f.id,
        userId: data.userId,
      });
      if (error) failures.push(error.message);
      else removed++;
    }

    await audit(
      supabaseAdmin,
      context.userId,
      null,
      "remove_user_mfa",
      { target_user_id: data.userId, factor_count: factors.length },
      { target_user_id: data.userId, factor_count: factors.length - removed, removed, failures },
    );
    if (failures.length) {
      console.error("removePlatformUserMfa: factors not removed", removed, "of", factors.length);
      throw new Error(USER_MESSAGES.mfaNotRemoved);
    }
    return { ok: true, removed };
  });
