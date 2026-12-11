import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A failed profile load on /pros/compare fell through to "Nothing to compare
// yet", which tells the visitor their selection is empty.
describe("/pros/compare when the profiles can't be loaded", () => {
  const src = readFileSync("src/routes/pros.compare.tsx", "utf8");
  it("shows the existing could-not-reach line before the empty state", () => {
    const err = src.indexOf("q.isError");
    const empty = src.indexOf("profiles.length === 0");
    expect(err).toBeGreaterThan(-1);
    expect(err).toBeLessThan(empty);
    expect(src).toContain("{COULDNT_REACH}");
  });
});
