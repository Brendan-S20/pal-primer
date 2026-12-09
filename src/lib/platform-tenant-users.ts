// The members of one business, for the Users tab on /platform/tenants/$id.
// The caller checks platform-admin before calling.
import { loadAccounts } from "@/lib/platform-directory.functions";

export type TenantUserRow = {
  user_id: string;
  email: string | null;
  role: string;
  created_at: string;
  last_sign_in_at: string | null;
  /** False when the account could not be read, so a missing sign-in time
   *  means "unknown" and must not be shown as "Never". */
  account_read: boolean;
};

export async function tenantUserRows(
  supabaseAdmin: any,
  memberships: Array<{ user_id: string; role: string; created_at: string }>,
): Promise<TenantUserRow[]> {
  if (!memberships.length) return [];
  // The same paged listUsers read as Platform > Tenants and Users: one call
  // per thousand accounts, with getUserById only for what the pages missed.
  const ids = Array.from(new Set(memberships.map((m) => m.user_id)));
  const { byId } = await loadAccounts(supabaseAdmin, ids, { wholeDirectory: true });
  return memberships.map((m) => {
    const account = byId.get(m.user_id);
    return {
      user_id: m.user_id,
      email: account?.email ?? null,
      role: m.role,
      created_at: m.created_at,
      last_sign_in_at: account?.last_sign_in_at ?? null,
      account_read: !!account,
    };
  });
}
