import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * #1331. A failed save on the client page toasted `e.message` as it came back,
 * so a validator's issue list reached the office. Same fix as #1356: every
 * save-failure toast goes through readableError.
 */

const DIR = "src/components/client-detail";
// Owned by open PRs (#1353, #1358); picked up once those merge.
const SKIP = new Set(["ActivityTab.tsx", "PlanAtSetPriceDrawer.tsx", "PetVaccines.tsx"]);
const FILES = readdirSync(resolve(__dirname, "..", DIR))
  .filter((f) => /\.tsx?$/.test(f) && !SKIP.has(f))
  .map((f) => `${DIR}/${f}`);

const RAW_TOAST =
  /toast\.error\(\s*(?:\(\s*\w+ as Error\s*\)|\w+\??)\.message\b|\$\{\(\w+ as Error\)\.message\}/;
// Left on purpose: a failed load or a third-party message, not our save.
const LEFT_ALONE = (line: string) =>
  line.includes("needs-wording") ||
  line.includes("Couldn't load") ||
  line.includes("quoteQ.error") ||
  line.includes("Couldn't open the preview") ||
  line.includes("error.message ??");

describe("a client-page save that fails says it was not saved", () => {
  it.each(FILES)("%s never toasts a raw error message", (file) => {
    const offenders = readFileSync(resolve(__dirname, "..", file), "utf8")
      .split("\n")
      .map((line, i) => ({ line: line.trim(), at: i + 1 }))
      .filter(({ line }) => RAW_TOAST.test(line) && !LEFT_ALONE(line));
    expect(offenders).toEqual([]);
  });
});
