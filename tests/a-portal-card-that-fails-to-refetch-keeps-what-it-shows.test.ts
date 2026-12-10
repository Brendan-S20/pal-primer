import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * #1400, section level: a refetch that fails (a return to the tab, offline)
 * keeps `data` and sets the error. A portal section that swaps itself for its
 * could-not-load card on any error then blanks what the client was reading.
 * The card is only for a read that never answered: `isError && !data`.
 */

const root = resolve(__dirname, "..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");
const SHELL = "portal.$slug.$token.tsx";

const files = [
  ...readdirSync(resolve(root, "src/routes"))
    // pay.$invoiceId: a payment start that failed is shown beside its data on purpose.
    .filter((f) => f.startsWith("portal.$slug.$token.") && f !== SHELL && !f.includes(".pay."))
    .map((f) => `src/routes/${f}`),
  ...readdirSync(resolve(root, "src/components/portal")).map((f) => `src/components/portal/${f}`),
  "src/lib/portal-ui.tsx",
];

// `xQ.isError` or `q.error` used as a bare condition, not narrowed by `!x.data`.
const BARE =
  /(?<!portalError\()\b(\w+)\.(isError|error)\b(?!\s*&&\s*!\1\.data)(?=\s*(\?|&&|\)|\|\|))/g;

describe("a portal section whose refetch fails keeps what it already shows", () => {
  for (const f of files) {
    it(`${f} shows a load error only when there is no data`, () => {
      const bare = [...read(f).matchAll(BARE)]
        .map((m) => m[0])
        // toast handlers read `e.error`-style args, not query state
        .filter((s) => /^(q|\w+Q)\./.test(s))
        // orgQ is the sign-in entry's company lookup, a whole page with no data to keep.
        .filter((s) => !s.startsWith("orgQ."));
      expect(bare).toEqual([]);
    });
  }
});
