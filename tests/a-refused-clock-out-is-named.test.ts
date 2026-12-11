import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// #1316: a queued clock-out the server kept refusing was discarded with a toast
// that named nothing, because a clock tap has no visit id. The shift then
// flipped back to "On the clock" with no hint why. The toast now carries the
// clock's own existing label ("Clock out") as its description.

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

describe("a refused clock-out is named when it is discarded", () => {
  it("reports it out of the sync, on the flat dead-letter branch", () => {
    const sync = read("src/lib/offline/sync.ts");
    expect(sync).toMatch(/deadLetteredClockOut: boolean/);
    expect(sync).toMatch(/deadLetteredKinds\.add\(action\.kind\)/);
    expect(sync).toMatch(/result\.deadLetteredClockOut = deadLetteredKinds\.has\("clock_out"\)/);
    // The branch must stay flat: delete, count, continue.
    const branch = /deadLetteredKinds\.add\(action\.kind\);[\s\S]{0,200}?continue;/.exec(sync);
    expect(branch, "dead-letter branch lost its continue").not.toBeNull();
  });

  it("describes the toast with an existing clock string, not new wording", () => {
    const q = read("src/components/QueueSync.tsx");
    expect(q).toMatch(/res\.deadLetteredClockOut\s*\?\s*tRef\.current\("clock\.clockOut"\)/);
    expect(q).toMatch(/namesFor\(res\.deadLetteredVisitIds\)/);
    const en = read("src/lib/i18n/locales/en.ts");
    expect(en).toMatch(/clockOut: "Clock out"/);
  });
});
