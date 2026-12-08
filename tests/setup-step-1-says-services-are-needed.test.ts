// #1230 item 1: a new business starts step 1 with no service ticked (F-06),
// and until now nothing on the page said one was required until Save was
// pressed and refused ("Choose the services you offer."). The step now says
// it up front, under the question, while nothing is ticked. The browser half
// is in tests/viewports/setup-step-1-says-what-it-still-needs.spec.ts.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SERVICES_NEEDED_HINT, showServicesNeededHint } from "@/lib/setup-business-problem";

const ROOT = join(import.meta.dirname, "..");

describe("setup step 1 says a service is needed before Save (#1230 item 1)", () => {
  it("shows the line while nothing is ticked and the answer is known", () => {
    expect(showServicesNeededHint({ lines: [], known: true, servicesAlertShown: false })).toBe(
      true,
    );
  });

  it("hides it once a service is ticked", () => {
    expect(
      showServicesNeededHint({ lines: ["dog_walking"], known: true, servicesAlertShown: false }),
    ).toBe(false);
  });

  it("hides it before the stored answer is read", () => {
    expect(showServicesNeededHint({ lines: [], known: false, servicesAlertShown: false })).toBe(
      false,
    );
  });

  it("gives way to the alert once Save has named the services question", () => {
    expect(showServicesNeededHint({ lines: [], known: true, servicesAlertShown: true })).toBe(
      false,
    );
  });

  it("is plain words, and the step draws it under the services question", () => {
    expect(SERVICES_NEEDED_HINT).toBe("Pick at least one to continue.");
    const src = readFileSync(join(ROOT, "src/routes/_authenticated/setup.tsx"), "utf8");
    expect(src).toContain("data-setup-services-needed");
    expect(src).toContain("{SERVICES_NEEDED_HINT}");
  });
});
