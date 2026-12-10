/* eslint-disable @typescript-eslint/no-explicit-any -- visit rows are untyped on the Schedule page */
/** Board lanes from the visits alone, for when the staff list is not there
 *  (see `allStaff`). One per tech holding a stop in the range, named as the
 *  visit names them. */
export function lanesFromVisits(visits: readonly any[]): any[] {
  const byId = new Map<string, any>();
  for (const v of visits) {
    const id = v?.assigned_staff_id;
    if (typeof id !== "string" || byId.has(id)) continue;
    byId.set(id, {
      id,
      display_name: v.staff?.display_name ?? null,
      is_field_tech: true,
      routing_available: true,
    });
  }
  return [...byId.values()];
}
