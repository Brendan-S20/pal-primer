// #1011 item 2: with no start location, the planner's ETA starts with a drive
// from a guessed point ("ETA 11:18 AM" after 198 guessed minutes). An unbooked
// visit shows no ETA until a start point exists. A booked time is untouched.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { honestEta } from "@/lib/start-point";
import { visitEta } from "@/lib/visit-eta";

const TZ = "America/Detroit";
const none = { orgHasLocation: false, staffWithStart: 0, disposalSites: 0 };
const unbooked = {
  scheduled_on: "2026-11-24",
  start_time: null,
  duration_min: 30,
  eta_start: "2026-11-24T16:18:00.000Z",
  eta_end: "2026-11-24T16:48:00.000Z",
};
const blank = { start: null, end: null, booked: false };

describe("#1011-2 an unbooked ETA needs a start point", () => {
  it("is not shown with no start point", () => {
    expect(honestEta(none, visitEta(unbooked, TZ))).toEqual(blank);
  });
  it("is not shown while the start points are unknown", () => {
    expect(honestEta(undefined, visitEta(unbooked, TZ))).toEqual(blank);
  });
  it("is the planner's, unchanged, once any start point exists", () => {
    for (const p of [
      { ...none, orgHasLocation: true },
      { ...none, staffWithStart: 1 },
      { ...none, disposalSites: 1 },
    ]) {
      expect(honestEta(p, visitEta(unbooked, TZ))).toEqual(visitEta(unbooked, TZ));
    }
  });
  it("leaves a booked time alone, start point or not", () => {
    const booked = visitEta({ ...unbooked, start_time: "09:00:00" }, TZ);
    expect(booked.booked).toBe(true);
    expect(honestEta(none, booked)).toEqual(booked);
    expect(honestEta(undefined, booked)).toEqual(booked);
  });
});

describe("#1011-2 the office screens use it", () => {
  for (const f of [
    "src/routes/_authenticated/routes.tsx",
    "src/components/VisitDetailDrawer.tsx",
    "src/components/schedule/MobileDayList.tsx",
    "src/components/schedule/ScheduleCalendar.tsx",
    "src/components/client-detail/VisitsTab.tsx",
  ]) {
    it(f, () => {
      const src = readFileSync(f, "utf8");
      // Every visitEta() whose time is drawn goes through the gate.
      expect(src).toContain("honestEta(startPoints, visitEta(");
      expect(src).not.toMatch(/(?<!honestEta\(startPoints, )visitEta\(\w+, tz\)\.start/);
    });
  }
  it("and the board does not warn about an ETA it is not showing", () => {
    expect(readFileSync("src/routes/_authenticated/routes.tsx", "utf8")).toContain(
      "eta_start: etaTrusted ? v.eta_start : null,",
    );
  });
  it("including the Tech load finish time", () => {
    expect(readFileSync("src/routes/_authenticated/routes.tsx", "utf8")).toContain(
      "(etaTrusted ? mine : [])",
    );
  });
});
