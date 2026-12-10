/** The two fields of a loaded visit a lane is drawn from. Anything else on
 *  the row is ignored. */
export type LaneSourceVisit = {
  assigned_staff_id?: unknown;
  staff?: { display_name?: string | null } | null;
} | null;

/** A board lane, in the shape the staff list gives one. */
export type VisitLane = {
  id: string;
  display_name: string | null;
  is_field_tech: true;
  routing_available: true;
};

/** Board lanes from the visits alone, for when the staff list is not there
 *  (see `allStaff`). One per tech holding a stop in the range, named as the
 *  visit names them. */
export function lanesFromVisits(visits: readonly LaneSourceVisit[]): VisitLane[] {
  const byId = new Map<string, VisitLane>();
  for (const v of visits) {
    const id = v?.assigned_staff_id;
    if (typeof id !== "string" || byId.has(id)) continue;
    byId.set(id, {
      id,
      display_name: v?.staff?.display_name ?? null,
      is_field_tech: true,
      routing_available: true,
    });
  }
  return [...byId.values()];
}
