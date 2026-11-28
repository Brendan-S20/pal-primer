import type { LatLng } from "@/lib/maps/types";

/**
 * Where a map with nothing on it should look (#1076).
 *
 * A day with no visits used to open on US_VIEW, the whole middle of North
 * America, with "No visits today." printed over Kansas. A dispatcher in Detroit
 * learns nothing from that. With no pins, the map frames the business's own
 * area instead, in this order:
 *
 *   1. the business address, if it has been geocoded;
 *   2. the service zones' centres;
 *   3. the technicians' route starts.
 *
 * The first source that has anything wins; they are not mixed, because a tech
 * who lives forty miles out should not drag the frame away from the office.
 * Only a business with none of the three keeps US_VIEW.
 */
export type HomeSources = {
  business: LatLng | null;
  zones: LatLng[];
  starts: LatLng[];
};

/** About city zoom: a metro area and its suburbs, not a street and not a state. */
export const HOME_ZOOM = 11;

export function homeAreaPoints(src: HomeSources | null | undefined): LatLng[] {
  if (!src) return [];
  if (src.business) return [src.business];
  if (src.zones.length > 0) return src.zones;
  return src.starts;
}

/**
 * How to frame those points. One point is centred at city zoom. Several are
 * fitted, but never closer than city zoom, so two zones a mile apart do not
 * snap the map to one street.
 */
export type HomeView =
  | { kind: "center"; center: LatLng; zoom: number }
  | { kind: "bounds"; points: LatLng[]; maxZoom: number };

export function homeView(points: LatLng[]): HomeView | null {
  if (points.length === 0) return null;
  if (points.length === 1) return { kind: "center", center: points[0], zoom: HOME_ZOOM };
  return { kind: "bounds", points, maxZoom: HOME_ZOOM };
}

/** A usable coordinate pair, or null. Zero-zero and out-of-range are not places. */
export function toLatLng(lat: unknown, lng: unknown): LatLng | null {
  if (typeof lat !== "number" || typeof lng !== "number") return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (lat === 0 && lng === 0) return null;
  return { lat, lng };
}
