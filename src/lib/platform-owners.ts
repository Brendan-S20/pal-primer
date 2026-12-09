// "Orgs with no active owner" (Platform > Health). Pure rule, no I/O.
// An org counts as owned when at least one user holds the owner role in it AND
// that user's staff row in the same org is active.
export type OwnerOrg = { id: string; name: string; created_at: string };
export type OwnerRole = { organization_id: string; user_id: string };
export type ActiveStaff = { organization_id: string; user_id: string };

export type OrgsWithoutOwner = { count: number; orgs: OwnerOrg[] };

export function orgsWithoutActiveOwner(
  orgs: OwnerOrg[],
  owners: OwnerRole[],
  staff: ActiveStaff[],
): OrgsWithoutOwner {
  const active = new Set(staff.map((s) => `${s.organization_id}:${s.user_id}`));
  const owned = new Set<string>();
  for (const o of owners) {
    if (active.has(`${o.organization_id}:${o.user_id}`)) owned.add(o.organization_id);
  }
  const missing = orgs
    .filter((o) => !owned.has(o.id))
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  return { count: missing.length, orgs: missing };
}
