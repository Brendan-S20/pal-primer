import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * #1331. These saves toasted `e.message` as it came back, so a validator's
 * issue list reached the owner as brackets and field paths. Each now goes
 * through readableError with the existing "not saved" line.
 */
const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");

const SAVES = [
  "src/components/ZoneEnabledSwitch.tsx",
  "src/components/FirstCleanupPricingCard.tsx",
  "src/components/FrequencyPricingCard.tsx",
  "src/components/settings/AddonsCatalog.tsx",
  "src/components/ZoneDrawer.tsx",
  "src/components/client-detail/PlanAtSetPriceDrawer.tsx",
  "src/routes/_authenticated/disputes.tsx",
];

describe("a failed save says 'not saved', not the raw message", () => {
  for (const f of SAVES) {
    it(f, () => {
      const src = read(f);
      const onErrors = src.split("\n").filter((l) => l.trim().startsWith("onError:"));
      expect(onErrors.some((l) => /toast\.error\(\s*(\(e as Error\)|e)\.message\)/.test(l))).toBe(false);
      expect(src).toContain('toast.error(readableError(e, i18n.t("common.notSaved")))');
    });
  }
});
