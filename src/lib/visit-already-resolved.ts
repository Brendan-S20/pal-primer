// The office canceled or skipped a visit while the tech's Start / Complete /
// Skip was on its way (or sitting in the offline queue). The SQL functions
// return quietly when no row matches, because a REPLAYED action on a visit
// already in the state it asked for must stay a quiet success. So the server
// looks at the visit afterwards, and a visit that ended up somewhere the
// action cannot be called "done" throws this code. The screen shows the
// existing sentence closeOut.alreadyResolved; the offline queue gives the
// action up instead of counting it as synced.
export const VISIT_ALREADY_RESOLVED = "visit_already_resolved";

export type VisitAction = "start" | "complete" | "skip";

/** Where a visit may be after the action's RPC, without the action having been
 *  refused. Anything else means the action did not apply. */
const REFUSED_STATES: Record<VisitAction, readonly string[]> = {
  // Started on a visit that is done already is a late replay; canceled or
  // skipped is the office having closed it.
  start: ["canceled", "skipped"],
  complete: ["canceled", "skipped"],
  // Skipping a visit that is already skipped is the same skip again.
  skip: ["canceled", "completed"],
};

export function visitActionRefused(action: VisitAction, status: string | null | undefined) {
  return !!status && REFUSED_STATES[action].includes(status);
}

export function isVisitAlreadyResolved(e: unknown): boolean {
  const m = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  return m.includes(VISIT_ALREADY_RESOLVED);
}
