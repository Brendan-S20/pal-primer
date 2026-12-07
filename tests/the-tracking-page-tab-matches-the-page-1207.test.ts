import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { trackingTabTitle } from "@/lib/live-tracking";

describe("the tracking page tab title (#1207)", () => {
  it("says the link is not valid for an unknown token", () => {
    expect(trackingTabTitle("invalid")).toBe("Tracking link not valid");
  });

  it("says it could not load when the request failed", () => {
    expect(trackingTabTitle("error")).toBe("Couldn't load tracking");
  });

  it("uses the visit's own headline once it is found", () => {
    expect(trackingTabTitle("found", { status: "ended", techName: null })).toBe(
      "Live tracking for this visit has ended",
    );
    expect(trackingTabTitle("found", { status: "done", techName: "Sam" })).toBe(
      "Today's visit is done",
    );
    expect(trackingTabTitle("found", { status: "en_route", techName: "Sam" })).toBe(
      "Sam is on the way",
    );
  });

  it("the route's static title no longer claims the tech is on the way", () => {
    const src = readFileSync("src/routes/track.$token.tsx", "utf8");
    expect(src).not.toMatch(/customerTitle\("Your tech is on the way"\)/);
    expect(src).toContain("useDocumentTitle(");
  });
});
