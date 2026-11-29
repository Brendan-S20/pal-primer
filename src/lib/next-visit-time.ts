// The time on the client page's "Next visit" line (#1011). It used to show
// the day and the address only.

import { formatClock, formatTime } from "@/lib/format";
import { honestEta, type StartPoints } from "@/lib/start-point";
import { bookedStartInstant, visitEta, type VisitEtaSource } from "@/lib/visit-eta";

type Window = { earliest: string | null; latest: string | null };

export type NextVisitSource = VisitEtaSource & {
  properties?: {
    earliest_service_time?: string | null;
    latest_service_time?: string | null;
  } | null;
  subscriptions?: { earliest_time?: string | null; latest_time?: string | null } | null;
};

/** The service's arrival window; the property's is the legacy fallback, as on
 *  the Visits tab. */
function arrivalWindow(v: NextVisitSource): Window {
  const sub = v.subscriptions;
  if (sub?.earliest_time || sub?.latest_time)
    return { earliest: sub.earliest_time ?? null, latest: sub.latest_time ?? null };
  return {
    earliest: v.properties?.earliest_service_time ?? null,
    latest: v.properties?.latest_service_time ?? null,
  };
}

/** The visit's time in words, or null when it has none. A booked start beats
 *  the route planner's estimate (#654), and an estimate says it is one. With no
 *  real start point there is no estimate (#1011-2), only the arrival window. */
export function nextVisitTime(
  v: NextVisitSource,
  tz: string,
  startPoints: StartPoints | null | undefined,
): string | null {
  const eta = honestEta(startPoints, visitEta(v, tz));
  if (eta.start) {
    const time = formatTime(eta.start, tz);
    return eta.booked ? time : `ETA ${time}`;
  }
  const { earliest, latest } = arrivalWindow(v);
  if (earliest && latest) return `arrival ${formatClock(earliest)} – ${formatClock(latest)}`;
  if (earliest) return `arrival after ${formatClock(earliest)}`;
  if (latest) return `arrival by ${formatClock(latest)}`;
  return null;
}

/** Where a visit falls within its day: the booked start or a shown ETA, else
 *  the arrival window's earliest (or latest) on the business's clock. */
function sortInstant(
  v: NextVisitSource,
  tz: string,
  startPoints: StartPoints | null | undefined,
): string | null {
  const { start } = honestEta(startPoints, visitEta(v, tz));
  if (start) return start;
  const { earliest, latest } = arrivalWindow(v);
  const at = bookedStartInstant(
    { scheduled_on: v.scheduled_on, start_time: earliest ?? latest },
    tz,
  );
  return at?.toISOString() ?? null;
}

/** Soonest first: by day, then by time within the day, so the line names the
 *  earlier of two visits on one day. A visit with no time sorts after them. */
export function bySoonestVisit(tz: string, startPoints: StartPoints | null | undefined) {
  const key = (v: NextVisitSource) => `${v.scheduled_on} ${sortInstant(v, tz, startPoints) ?? "~"}`;
  return (a: NextVisitSource, b: NextVisitSource) => {
    const [x, y] = [key(a), key(b)];
    return x < y ? -1 : x > y ? 1 : 0;
  };
}
