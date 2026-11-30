// Which account, if any, already holds an address. Server only: it reads the
// auth server's user list with the service key, and nothing it finds is ever
// told to the person signing up.
//
// supabase-js's listUsers takes no search argument, so this asks the auth
// server itself. Its `filter` matches any address CONTAINING the text, so only
// an exact match counts, and every page is read until there is one or no more.

import { resolveSupabaseUrl } from "@/lib/supabase-url";

export type AccountAtAddress = {
  id: string;
  email?: string | null;
  email_confirmed_at?: string | null;
  app_metadata?: Record<string, unknown> | null;
};

const PER_PAGE = 200;
const MAX_PAGES = 10;

/** Null only when the list was read to its end without the address. Throws
 *  when it could not tell. Errors carry a status, never the address. */
export async function findAccountByEmail(
  email: string,
  fetchImpl: typeof fetch = fetch,
): Promise<AccountAtAddress | null> {
  const key = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("account lookup has no service key");
  // New Supabase API keys are opaque strings, not bearer tokens.
  const headers: Record<string, string> = key.startsWith("sb_secret_")
    ? { apikey: key }
    : { apikey: key, Authorization: `Bearer ${key}` };
  const wanted = email.trim().toLowerCase();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const query = new URLSearchParams({
      filter: wanted,
      page: String(page),
      per_page: String(PER_PAGE),
    });
    const res = await fetchImpl(`${resolveSupabaseUrl()}/auth/v1/admin/users?${query}`, {
      headers,
    });
    if (!res.ok) throw new Error(`account lookup answered ${res.status}`);
    const body = (await res.json()) as { users?: AccountAtAddress[] };
    if (!Array.isArray(body.users)) throw new Error("account lookup answered without a list");
    const found = body.users.find((u) => u.email?.toLowerCase() === wanted);
    if (found) return found;
    if (body.users.length < PER_PAGE) return null;
  }
  throw new Error("account lookup did not reach the end of the list");
}
