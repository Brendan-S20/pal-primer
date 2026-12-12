// Read for Platform > Health "Orgs with no active owner". Read only; the caller
// checks platform-admin first. Names only the columns it needs: no customer
// data, no emails, no user ids leave this file.
import type { SupabaseClient } from "@supabase/supabase-js";
import { orgsWithoutActiveOwner, type OrgsWithoutOwner } from "@/lib/platform-owners";
import { readRefused } from "@/lib/error-tag";

type Row = Record<string, string>;
const PAGE = 1000;
const MAX_PAGES = 50;

async function readAll<T>(
  build: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let p = 0; p < MAX_PAGES; p++) {
    const { data, error } = await build(p * PAGE, p * PAGE + PAGE - 1);
    if (error) throw readRefused(error, "readAll");
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
  throw new Error("Too many rows to scan");
}

export async function readOrgsWithoutOwner(db: SupabaseClient): Promise<OrgsWithoutOwner> {
  const [orgs, owners, staff] = await Promise.all([
    readAll<Row>((a, b) =>
      db
        .from("organizations")
        .select("id, name, created_at")
        .is("deleted_at", null)
        .order("id")
        .range(a, b),
    ),
    readAll<Row>((a, b) =>
      db
        .from("user_roles")
        .select("organization_id, user_id")
        .eq("role", "owner")
        .order("user_id")
        .range(a, b),
    ),
    readAll<Row>((a, b) =>
      db
        .from("staff")
        .select("organization_id, user_id")
        .eq("active", true)
        .order("user_id")
        .range(a, b),
    ),
  ]);
  return orgsWithoutActiveOwner(orgs as never, owners as never, staff as never);
}
