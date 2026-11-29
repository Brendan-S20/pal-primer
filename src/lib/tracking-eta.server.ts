// The tracking page's "Arriving" line, with no start point (#1011-2).
// public_visit_tracking returns neither the business nor the booked time, so
// both are read here by the same token.
import type { TrackingDoc } from "@/lib/live-tracking";
import { orgHasStartPoint, type Db } from "@/lib/start-point.server";
import { statableWindow } from "@/lib/start-point-eta";

export async function statableTrackingDoc(
  db: Db,
  token: string,
  doc: TrackingDoc | null,
): Promise<TrackingDoc | null> {
  // Only an en route page states a time.
  if (!doc || doc.status !== "en_route" || !(doc.eta_start || doc.eta_end)) return doc;
  const none = { ...doc, eta_start: null, eta_end: null };
  try {
    const { data: v, error } = await db
      .from("visits")
      .select("organization_id, scheduled_on, start_time, duration_min")
      .eq("tracking_token", token)
      .maybeSingle();
    if (error || !v) return none;
    const hasStart = await orgHasStartPoint(v.organization_id, db);
    return {
      ...doc,
      ...statableWindow(
        hasStart,
        { ...v, eta_start: doc.eta_start, eta_end: doc.eta_end },
        doc.timezone,
      ),
    };
  } catch (e) {
    console.warn("tracking could not check the start point; no arrival time", e);
    return none;
  }
}
