// Setup step 1 says the zone is a guess until the address is in (#1230 item 4).
//
// On a laptop in California the step showed "Pacific (Los Angeles)" with no
// hint, then switched to Eastern once a Detroit address was typed. The pick
// was right both times, but the first one read as settled. The step now says
// where the guess came from while no address gives a zone, and drops the line
// once one does or once the owner picks a zone by hand. What is saved does
// not change: suggestSetupTimezone still decides it.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { suggestSetupTimezone, timezoneFromUsAddress } from "@/lib/org-timezone";

const ROOT = join(import.meta.dirname, "..");
const setup = readFileSync(join(ROOT, "src/routes/_authenticated/setup.tsx"), "utf8");

describe("setup time zone before an address", () => {
  it("shows the browser's zone, with a line saying it is a guess", () => {
    expect(timezoneFromUsAddress("")).toBeNull();
    expect(suggestSetupTimezone({ saved: null, device: "America/Los_Angeles", address: "" })).toBe(
      "America/Los_Angeles",
    );
    expect(setup).toContain(
      "const tzIsGuess = tz === null && !alreadyDone && !timezoneFromUsAddress(addressVal);",
    );
    expect(setup).toMatch(/\{tzIsGuess \? \(\s*<p\s+id="setup-timezone-guess"/);
    expect(setup).toContain(
      "From your browser. We'll update it from your address once you enter one.",
    );
    expect(setup).toContain('aria-describedby={tzIsGuess ? "setup-timezone-guess" : undefined}');
  });

  it("drops the line once the address gives the zone", () => {
    const addr = "123 Main St, Detroit, MI 48201";
    expect(timezoneFromUsAddress(addr)).toBe("America/Detroit");
    expect(
      suggestSetupTimezone({ saved: null, device: "America/Los_Angeles", address: addr }),
    ).toBe("America/Detroit");
  });

  it("leaves what is saved alone", () => {
    expect(setup).toContain("const writeTz = tz !== null || !alreadyDone;");
    expect(setup).toContain("...(writeTz ? { timezone: tzVal } : {})");
  });
});
