// Which account, if any, already holds an address. Server only: it reads the
// auth server's user list with the service key, and nothing it finds is ever
// told to the person signing up.
//
// supabase-js's listUsers takes no search argument, so this asks the auth
// server itself. Its `filter` matches any address CONTAINING the text, so only
// an exact match counts, and every page is read until there is one or no more.

import { AccountLookupError } from "@/lib/error-tag";
import { resolveSupabaseUrl } from "@/lib/supabase-url";

export type AccountAtAddress = {
  id: string;
  email?: string | null;
  email_confirmed_at?: string | null;
  app_metadata?: Record<string, unknown> | null;
  user_metadata?: Record<string, unknown> | null;
};

const PER_PAGE = 200;
const MAX_PAGES = 10;
/** For the whole lookup, every page and its body included. A sign-up that
 *  cannot get an answer fails and says to try again. */
export const LOOKUP_TIMEOUT_MS = 8_000;

/** Null only when the list was read to its end without the address. Throws
 *  AccountLookupError when it could not tell. Nothing the network or the
 *  server said is passed on: either can quote the address that was asked for. */
export async function findAccountByEmail(
  email: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = LOOKUP_TIMEOUT_MS,
): Promise<AccountAtAddress | null> {
  const key = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new AccountLookupError("account lookup has no service key");
  // New Supabase API keys are opaque strings, not bearer tokens.
  const headers: Record<string, string> = key.startsWith("sb_secret_")
    ? { apikey: key }
    : { apikey: key, Authorization: `Bearer ${key}` };
  const wanted = email.trim().toLowerCase();
  const signal = AbortSignal.timeout(timeoutMs);
  const failed = (what: string) =>
    new AccountLookupError(signal.aborted ? "account lookup timed out" : what);
  for (let page = 1; page <= MAX_PAGES; page++) {
    const query = new URLSearchParams({
      filter: wanted,
      page: String(page),
      per_page: String(PER_PAGE),
    });
    let res: Response;
    try {
      res = await fetchImpl(`${resolveSupabaseUrl()}/auth/v1/admin/users?${query}`, {
        headers,
        signal,
      });
    } catch {
      throw failed("account lookup could not reach the auth server");
    }
    if (!res.ok) throw failed(`account lookup answered ${res.status}`);
    let body: { users?: AccountAtAddress[] } | null;
    try {
      body = (await res.json()) as { users?: AccountAtAddress[] } | null;
    } catch {
      throw failed("account lookup answered with something unreadable");
    }
    if (!Array.isArray(body?.users)) throw failed("account lookup answered without a list");
    const found = body.users.find((u) => u.email?.toLowerCase() === wanted);
    if (found) return found;
    if (body.users.length < PER_PAGE) return null;
  }
  throw new AccountLookupError("account lookup did not reach the end of the list");
}
