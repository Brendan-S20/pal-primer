import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { readableError } from "@/lib/readable-error";

/**
 * #1331. A failed import commit, retry, undo or cancel, and a failed weather
 * reschedule or its undo, toasted `e.message` as it came back, so a validator's
 * issue list reached the owner as brackets and field paths. Each now goes
 * through readableError with the fallback the call already had (or the existing
 * "not saved" line for the reschedule). The weather check (#1383) uses the strip's own
 * "Couldn't check the weather." line as its fallback.
 */
const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");

describe("a failed import or weather move does not show a raw message", () => {
  it("imports.$batchId toasts through readableError with its own fallbacks", () => {
    const src = read("src/routes/_authenticated/imports.$batchId.tsx");
    expect(src).not.toMatch(/toast\.error\(\s*(\(e as Error\)|e)\?\.message/);
    for (const fb of ["Commit failed", "The import did not finish", "Undo failed", "Cancel failed"]) {
      expect(src).toContain(`toast.error(readableError(e, "${fb}"))`);
    }
  });

  it("WeatherStrip's reschedule and its undo say 'not saved'; the analysis stays raw", () => {
    const src = read("src/components/WeatherStrip.tsx");
    const raw = src.split("\n").filter((l) => /toast\.error\(e\.message\)/.test(l));
    expect(raw).toHaveLength(0);
    expect(src.match(/readableError\(e, i18n\.t\("common\.notSaved"\)\)/g)).toHaveLength(2);
  });

  it("WeatherStrip's weather check falls back to its own 'Couldn't check the weather.' line (#1383)", () => {
    const src = read("src/components/WeatherStrip.tsx");
    expect(src).toContain('toast.error(readableError(e, "Couldn\'t check the weather."))');
    const issues = JSON.stringify([{ code: "invalid_type", path: ["day"], message: "Required" }]);
    expect(readableError(new Error(issues), "Couldn't check the weather.")).toBe("Couldn't check the weather.");
    expect(readableError(new Error("No forecast for that day"), "Couldn't check the weather.")).toBe(
      "No forecast for that day",
    );
  });

  it("a validator's issue list becomes the fallback", () => {
    const issues = JSON.stringify([{ code: "invalid_type", path: ["batchId"], message: "Required" }]);
    expect(readableError(new Error(issues), "Commit failed")).toBe("Commit failed");
  });
});
