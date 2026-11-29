// #1011: after a tech signed back in, My day showed Mon Nov 9 (10 missed
// stops) instead of today. The guard holds the address it bounced
// (/my-day?date=…) and /auth delivered it, old day and all. A return path now
// opens My day on today; a link somebody tapped still opens the day it names.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  __resetDeepLinkForTests,
  beginSignOut,
  holdDeepLink,
  markLanded,
  noteTappedLink,
  routeDeepLink,
  signedInAgain,
  signedOut,
  takeDeepLink,
  takeLinkForLanding,
  takeWebTap,
  webTapHref,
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
    beginSignOut();
    signedInAgain();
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

// The native app while open, with a session the server refuses: supabase-js
// announces SIGNED_OUT before getUser() answers, so it arrives between the tap
// and the guard's hold.
describe("the refused session announces SIGNED_OUT before the guard holds the tap", () => {
  const afterTheRefusal = () => {
    signedOut(); // the root's listener, on a phone that had already landed
    returnHereAfterSignIn(PUSH);
    return takeDeepLink();
  };

  it("a tapped notification keeps its day and stop", () => {
    markLanded();
    noteTappedLink(PUSH);
    expect(afterTheRefusal()).toBe(PUSH);
  });

  it("so does an app link", async () => {
    markLanded();
    await routeDeepLink(PUSH, {
      pathname: () => "/dashboard",
      idle: async () => {},
      push: vi.fn(),
    });
    expect(afterTheRefusal()).toBe(PUSH);
  });

  it("so does a link /auth delivered", () => {
    holdDeepLink(PUSH);
    expect(takeLinkForLanding()).toBe(PUSH);
    expect(afterTheRefusal()).toBe(PUSH);
  });

  it("a day nobody tapped still comes back as today", () => {
    markLanded();
    expect(afterTheRefusal()).toBe("/my-day");
  });

  it("a deliberate sign-out, then its SIGNED_OUT, still forgets the tap", () => {
    markLanded();
    noteTappedLink(PUSH);
    beginSignOut();
    signedOut();
    signedInAgain();
    returnHereAfterSignIn(PUSH);
    expect(takeDeepLink()).toBe("/my-day");
  });
});

/** Runs the real notificationclick handler and returns what it did. */
async function tapWebPush(url: string, openAt?: string) {
  const origin = "https://app.example";
  const opened: string[] = [];
  const navigated: string[] = [];
  let focused = 0;
  const client = openAt && {
    url: origin + openAt,
    focus: async () => {
      focused++;
    },
    navigate: async (to: string) => {
      navigated.push(to.slice(origin.length));
    },
  };
  let click: ((e: unknown) => void) | undefined;
  const self = {
    location: { origin },
    addEventListener: (name: string, fn: (e: unknown) => void) => {
      if (name === "notificationclick") click = fn;
    },
    clients: {
      matchAll: async () => (client ? [client] : []),
      openWindow: async (to: string) => {
        opened.push(to.slice(origin.length));
      },
    },
  };
  new Function(
    "self",
    readFileSync(join(import.meta.dirname, "..", "public/push-handlers.js"), "utf8"),
  )(self);
  let done: Promise<unknown> | undefined;
  click!({
    notification: { close: () => {}, data: { url } },
    waitUntil: (p: Promise<unknown>) => {
      done = p;
    },
  });
  await done;
  return { opened, navigated, focused };
}

describe("a web notification tap is a full page load", () => {
  const FLAGGED = `${PUSH}&tapped=1`;

  it("the service worker flags the My day link it opens", async () => {
    expect((await tapWebPush(PUSH)).opened).toEqual([FLAGGED]);
    expect((await tapWebPush(PUSH, "/dashboard")).navigated).toEqual([FLAGGED]);
  });

  it("a window already showing that stop is focused, not reloaded", async () => {
    expect(await tapWebPush(PUSH, PUSH)).toEqual({ opened: [], navigated: [], focused: 1 });
  });

  it("other pages are opened as they are", async () => {
    expect((await tapWebPush("/notifications")).opened).toEqual(["/notifications"]);
  });

  it("the guard takes the flag out, and the refused tap keeps its day and stop", () => {
    expect(takeWebTap(FLAGGED)).toEqual({ date: "2026-12-02", visit: VISIT });
    // The guard runs again on the replaced address, and the session is refused.
    expect(takeWebTap(PUSH)).toBeNull();
    returnHereAfterSignIn(PUSH);
    expect(takeDeepLink()).toBe(PUSH);
  });

  it("the same address without the flag is a leftover", () => {
    expect(takeWebTap(PUSH)).toBeNull();
    returnHereAfterSignIn(PUSH);
    expect(takeDeepLink()).toBe("/my-day");
  });

  it("only My day's flag is taken", () => {
    expect(takeWebTap("/routes?tapped=1")).toBeNull();
  });

  it("the guard replaces the address before it asks who is signed in", () => {
    const shell = readFileSync(
      join(import.meta.dirname, "..", "src/routes/_authenticated/route.tsx"),
      "utf8",
    );
    expect(shell).toMatch(
      /takeWebTap\(location\.href\);\s*if \(webTap\) throw redirect\(\{[^}]*replace: true[\s\S]*await resolveIdentity\(\)/,
    );
  });
});

describe("a row on the Alerts page is a full page load too", () => {
  it("flags a My day link the same way the service worker does", async () => {
    expect(webTapHref(PUSH)).toBe((await tapWebPush(PUSH)).opened[0]);
  });

  it("the refused tap keeps its day and stop", () => {
    const query = takeWebTap(webTapHref(PUSH));
    expect(query).toEqual({ date: "2026-12-02", visit: VISIT });
    returnHereAfterSignIn(PUSH);
    expect(takeDeepLink()).toBe(PUSH);
  });

  it("keeps a hash, and flags a bare My day link", () => {
    expect(webTapHref("/my-day?date=2026-12-02#stop")).toBe(
      "/my-day?date=2026-12-02&tapped=1#stop",
    );
    expect(webTapHref("/my-day")).toBe("/my-day?tapped=1");
  });

  it("leaves every other link as it is", () => {
    for (const link of ["/routes", "/invoices#field-collections", "/platform/tenants/1"]) {
      expect(webTapHref(link)).toBe(link);
    }
  });

  it("the row uses it", () => {
    const page = readFileSync(
      join(import.meta.dirname, "..", "src/routes/_authenticated/notifications.tsx"),
      "utf8",
    );
    expect(page).toContain("href={webTapHref(n.link)}");
  });
});
