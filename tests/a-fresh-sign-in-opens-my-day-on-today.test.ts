// #1011: after a tech signed back in, My day showed Mon Nov 9 (10 missed
// stops) instead of today. The guard holds the address it bounced
// (/my-day?date=…) and /auth delivered it, old day and all. A return path now
// opens My day on today; a link somebody tapped still opens the day it names.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  __resetDeepLinkForTests,
  forgetDeepLink,
  holdDeepLink,
  noteTappedLink,
  routeDeepLink,
  takeDeepLink,
} from "@/lib/pending-deep-link";
import { returnHereAfterSignIn } from "@/lib/signed-out";

const VISIT = "11111111-1111-4111-8111-111111111111";
const STAFF = "22222222-2222-4222-8222-222222222222";
const PUSH = `/my-day?date=2026-12-02&visit=${VISIT}`;

beforeEach(() => __resetDeepLinkForTests());

describe("the page held for after sign-in", () => {
  it.each([
    ["/my-day?date=2026-11-09", "/my-day"],
    ["/my-day/?date=2026-11-09#top", "/my-day"],
    [`/my-day?date=2026-11-09&visit=${VISIT}&action=complete`, "/my-day"],
    [`/my-day?date=2026-11-09&staff=${STAFF}`, `/my-day?staff=${STAFF}`],
    ["/my-day", "/my-day"],
  ])("%s comes back as %s", (left, back) => {
    returnHereAfterSignIn(left);
    expect(takeDeepLink()).toBe(back);
  });

  it("leaves every other page's address alone", () => {
    for (const path of ["/routes?date=2026-11-09", "/my-schedule?date=2026-11-09", "/clients/a"]) {
      returnHereAfterSignIn(path);
      expect(takeDeepLink()).toBe(path);
    }
  });
});

describe("a tapped link keeps the day it names", () => {
  it("while it waits for /auth", () => {
    holdDeepLink(PUSH);
    expect(takeDeepLink()).toBe(PUSH);
  });

  it("when the guard bounces the app link just pushed", async () => {
    await routeDeepLink(PUSH, {
      pathname: () => "/dashboard",
      idle: async () => {},
      push: vi.fn(),
    });
    returnHereAfterSignIn(PUSH);
    expect(takeDeepLink()).toBe(PUSH);
  });

  it("when the guard bounces a tapped notification", () => {
    noteTappedLink(PUSH);
    returnHereAfterSignIn(PUSH);
    expect(takeDeepLink()).toBe(PUSH);
  });

  it("but not for a different day, a minute later, or after a sign-out", () => {
    noteTappedLink(PUSH);
    returnHereAfterSignIn("/my-day?date=2026-11-09");
    expect(takeDeepLink()).toBe("/my-day");

    noteTappedLink(PUSH, Date.now() - 61_000);
    returnHereAfterSignIn(PUSH);
    expect(takeDeepLink()).toBe("/my-day");

    noteTappedLink(PUSH);
    forgetDeepLink();
    returnHereAfterSignIn(PUSH);
    expect(takeDeepLink()).toBe("/my-day");
  });

  it("the signed-in shell marks a notification tap before pushing it", () => {
    const shell = readFileSync(
      join(import.meta.dirname, "..", "src/routes/_authenticated/route.tsx"),
      "utf8",
    );
    expect(shell).toMatch(/noteTappedLink\(path\);\s*router\.history\.push\(path\);/);
  });
});
