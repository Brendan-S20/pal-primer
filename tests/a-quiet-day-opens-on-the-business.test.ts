// #1076 (weekly product audit, 2026-11-28): Riverbend Pet Services, Detroit
// area, Saturday with no visits. Schedule → Today → Map opened on the whole
// middle of North America (US_VIEW, zoom 4) with "No visits today." over
// Kansas, because the map only ever moved when there were pins.
//
// Wanted: with no pins, centre on the business address (else the zones, else
// the techs' route starts) at about zoom 11. US_VIEW only for a business with
// none of those.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HOME_ZOOM, homeAreaPoints, homeView, toLatLng } from "@/lib/maps/home-area";

const office = { lat: 42.4734, lng: -83.2219 }; // Southfield
const zoneA = { lat: 42.3314, lng: -83.0458 };
const zoneB = { lat: 42.5803, lng: -83.0302 };
const farStart = { lat: 42.9634, lng: -85.6681 }; // a tech who lives in Grand Rapids

describe("#1076: which area a quiet day looks at", () => {
  it("the business address wins, and nothing is mixed in with it", () => {
    expect(homeAreaPoints({ business: office, zones: [zoneA, zoneB], starts: [farStart] })).toEqual(
      [office],
    );
  });

  it("no address: the zones", () => {
    expect(homeAreaPoints({ business: null, zones: [zoneA, zoneB], starts: [farStart] })).toEqual([
      zoneA,
      zoneB,
    ]);
  });

  it("no address and no zones: the techs' route starts", () => {
    expect(homeAreaPoints({ business: null, zones: [], starts: [farStart] })).toEqual([farStart]);
  });

  it("none of the three, or not loaded yet: nothing, so US_VIEW stays", () => {
    expect(homeAreaPoints({ business: null, zones: [], starts: [] })).toEqual([]);
    expect(homeAreaPoints(null)).toEqual([]);
    expect(homeAreaPoints(undefined)).toEqual([]);
  });
});

describe("#1076: how it is framed", () => {
  it("about city zoom", () => {
    expect(HOME_ZOOM).toBe(11);
  });

  it("one place is centred at city zoom", () => {
    expect(homeView([office])).toEqual({ kind: "center", center: office, zoom: HOME_ZOOM });
  });

  it("several are fitted, never closer than city zoom", () => {
    expect(homeView([zoneA, zoneB])).toEqual({
      kind: "bounds",
      points: [zoneA, zoneB],
      maxZoom: HOME_ZOOM,
    });
  });

  it("nothing is no view", () => {
    expect(homeView([])).toBeNull();
  });
});

describe("#1076: a coordinate has to be a place", () => {
  it("keeps a real pair", () => {
    expect(toLatLng(42.47, -83.22)).toEqual({ lat: 42.47, lng: -83.22 });
  });
  it("drops null, strings, NaN, out of range and 0,0", () => {
    expect(toLatLng(null, -83)).toBeNull();
    expect(toLatLng("42", "-83")).toBeNull();
    expect(toLatLng(Number.NaN, -83)).toBeNull();
    expect(toLatLng(91, -83)).toBeNull();
    expect(toLatLng(42, 181)).toBeNull();
    expect(toLatLng(0, 0)).toBeNull();
  });
});

describe("#1076: the wiring", () => {
  const root = join(__dirname, "..");
  const map = readFileSync(join(root, "src/components/RouteMap.tsx"), "utf8");
  const routes = readFileSync(join(root, "src/routes/_authenticated/routes.tsx"), "utf8");

  it("the empty branch of the map frames the home area, through fitBounds", () => {
    const empty = map.slice(map.indexOf("if (points.length === 0) {"));
    const branch = empty.slice(0, empty.indexOf("return;\n    }") + 1);
    expect(branch).toMatch(/homeView\(home\)/);
    expect(branch).toMatch(/map\.fitBounds\(\[view\.center\]/);
    // setView is the location button's path and drops Google's pooled-map
    // replay of a fit (#773).
    expect(branch).not.toMatch(/map\.setView\(/);
  });

  it("a located owner is not pulled back by a refetch of the same empty day", () => {
    expect(map).toMatch(/nextFit\(fitMemoryRef\.current, `home:\$\{homeKey\}`, home\.length\)/);
  });

  it("the schedule's map panel passes the business's area (Today, any day, Week)", () => {
    expect(routes).toMatch(/const homeArea = useMapHome\(\);/);
    expect(routes).toMatch(/homeArea=\{homeArea\}/);
  });
});
