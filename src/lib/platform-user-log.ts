// Pure pieces of the Platform Admin user log (#1129): what each source's rows
// say in plain words, and how the sources merge. No secrets pass through here:
// a row is a time, a kind, who, which business and one sentence.

import { humanizeAuditAction, humanizeEnum } from "@/lib/humanize";

export const USER_LOG_FILTERS = ["all", "signup", "signin", "invite", "role", "billing", "admin"] as const;
export type UserLogFilter = (typeof USER_LOG_FILTERS)[number];
export type UserLogKind = "signup" | "signin" | "invite" | "role" | "billing" | "admin" | "account";

export interface UserLogRow {
  id: string;
  at: string;
  kind: UserLogKind;
  who: string;
  org: string | null;
  description: string;
}

/** Sources the database may not have yet (the migration is a separate step). */
export type UserLogSource = "auth" | "roles";

export interface AuthLogEntry {
  logged_at: string;
  action: string;
  actor_email: string | null;
  user_id: string | null;
  ip_address: string | null;
}

const AUTH_KIND: Record<string, UserLogKind> = {
  user_signedup: "signup",
  login: "signin",
  user_invited: "invite",
};

export function authActionsFor(filter: UserLogFilter): string[] | null {
  if (filter === "signup") return ["user_signedup"];
  if (filter === "signin") return ["login"];
  if (filter === "invite") return ["user_invited"];
  return filter === "all" ? null : [];
}

const AUTH_WORDS: Record<string, string> = {
  user_signedup: "Signed up",
  login: "Signed in",
  user_invited: "Was invited to HoundStack",
  user_recovery_requested: "Asked for a password reset",
  user_confirmation_requested: "Asked to confirm an email address",
  user_deleted: "Account deleted",
  user_modified: "Account details changed",
  user_repeated_signup: "Tried to sign up again",
  logout: "Signed out",
};

export function authRow(e: AuthLogEntry): UserLogRow {
  const words = AUTH_WORDS[e.action] ?? humanizeEnum(e.action);
  return {
    id: `auth:${e.logged_at}:${e.user_id ?? ""}:${e.action}`,
    at: e.logged_at,
    kind: AUTH_KIND[e.action] ?? "account",
    who: e.actor_email ?? "Unknown account",
    org: null,
    description: e.ip_address ? `${words} from ${e.ip_address}` : words,
  };
}

export function roleWords(from: string | null, to: string | null): string {
  if (!from && to) return `Added as ${humanizeEnum(to).toLowerCase()}`;
  if (from && !to) return `Removed (was ${humanizeEnum(from).toLowerCase()})`;
  return `Role changed from ${humanizeEnum(from).toLowerCase()} to ${humanizeEnum(to).toLowerCase()}`;
}

export function inviteRows(inv: {
  id: string;
  email: string;
  role: string;
  status: string;
  created_at: string;
  accepted_at: string | null;
}, inviter: string | null, org: string | null): UserLogRow[] {
  const rows: UserLogRow[] = [{
    id: `invite:${inv.id}:sent`,
    at: inv.created_at,
    kind: "invite",
    who: inviter ?? "A teammate",
    org,
    description: `Invited ${inv.email} as ${humanizeEnum(inv.role).toLowerCase()}${inv.status === "revoked" ? " (since revoked)" : ""}`,
  }];
  if (inv.accepted_at) {
    rows.push({
      id: `invite:${inv.id}:accepted`,
      at: inv.accepted_at,
      kind: "invite",
      who: inv.email,
      org,
      description: `Accepted the invite as ${humanizeEnum(inv.role).toLowerCase()}`,
    });
  }
  return rows;
}

export function adminRow(r: { id: string; action: string; created_at: string }, who: string | null, org: string | null): UserLogRow {
  return {
    id: `admin:${r.id}`,
    at: r.created_at,
    kind: r.action === "billing_status_change" ? "billing" : "admin",
    who: who ?? (r.action === "billing_status_change" ? "The billing system" : "A platform admin"),
    org,
    description: humanizeAuditAction(r.action),
  };
}

export function stripeRow(e: { id: string; type: string; received_at: string; error: string | null }): UserLogRow {
  return {
    id: `stripe:${e.id}`,
    at: e.received_at,
    kind: "billing",
    who: "Stripe",
    org: null,
    description: `${humanizeEnum(e.type.replace(/\./g, " "))}${e.error ? " (could not be processed)" : ""}`,
  };
}

/** Newest first, capped, with the cursor for the next page. `more` is true
 *  whenever the merge dropped rows or any source filled its own page. */
export function mergeLog(rows: UserLogRow[], limit: number, sourceFull: boolean) {
  const sorted = [...rows].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : -1));
  const page = sorted.slice(0, limit);
  const more = sorted.length > limit || sourceFull;
  return { rows: page, nextBefore: more && page.length ? page[page.length - 1].at : null };
}

export function rowMatches(row: UserLogRow, search: string): boolean {
  const q = search.trim().toLowerCase();
  if (!q) return true;
  return [row.who, row.description, row.org ?? ""].some((s) => s.toLowerCase().includes(q));
}
