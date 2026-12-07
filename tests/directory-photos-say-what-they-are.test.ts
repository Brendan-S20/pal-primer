import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// Brendan, 2026-12-07: Directory Photos needed a line saying what they are and
// why HoundStack reviews them.
describe("Settings → Directory listing → Photos", () => {
  const src = readFileSync("src/components/directory/DirectoryPhotosSettings.tsx", "utf8").replace(/\s+/g, " ");
  it("says what the photos are and why they are checked", () => {
    expect(src).toMatch(/Photos of your work that pet owners see on your listing\./);
    expect(src).toMatch(/HoundStack checks each one before it shows, because the listing is public\./);
  });
});
