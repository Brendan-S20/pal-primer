// No arrival estimate without a start point (#1011-2), for the surfaces that
// send or show a time from the server: the portal, "on my way", live tracking,
// the calendar feed, the lock screen, late alerts and My Day.
//
// The route planner measures from the technician's start address, else the
// business address, else a dump site, else a point guessed from the day's own
// stops. In that last case its eta_start / eta_end are not shown. A booked time
// is the customer's appointment, not an estimate, so it still is.
import { visitEta, type VisitEtaSource } from "@/lib/visit-eta";

type Window = { eta_start: string | null; eta_end: string | null };

/** The window a surface may state for one visit. With a real start point, the
 *  row's own; without one, the booked window, else none. */
export function statableWindow(
  hasStart: boolean,
  v: VisitEtaSource,
  tz: string | null | undefined,
): Window {
  if (hasStart) return { eta_start: v.eta_start ?? null, eta_end: v.eta_end ?? null };
  const eta = visitEta(v, tz || undefined);
  return eta.booked
    ? { eta_start: eta.start, eta_end: eta.end }
    : { eta_start: null, eta_end: null };
}

/** For readers that already put a booked start first (visitEta): drops the
 *  planner's estimate from unbooked rows and leaves booked rows alone. */
export function withoutUnbookedEtas<R extends VisitEtaSource>(hasStart: boolean, rows: R[]): R[] {
  if (hasStart) return rows;
  return rows.map((r) => (visitEta(r).booked ? r : { ...r, eta_start: null, eta_end: null }));
}
