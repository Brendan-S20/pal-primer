/**
 * Schedule, reopened offline, keeps the day it last loaded (#1311, #1339).
 *
 * The unit tests prove the pieces: the visits for a day are on the read-cache
 * allowlist, a saved copy is restored on launch, and with no staff list the
 * lanes come from the visits themselves. This proves the SCREEN, in a real
 * browser: a dispatcher loads today's board online, the device goes offline,
 * the app is reopened, and the board still shows the stop in its tech's lane
 * under "Offline: saved copy…", not "Couldn't load this day." and not an empty
 * "No visits" day.
 *
 * ── HOW THE RELOAD WORKS OFFLINE ────────────────────────────────────────────
 *
 * `context.setOffline(true)` takes 127.0.0.1 down too, and the dev server is
 * where the app's own files come from. In production the PWA worker or the
 * native bundle serves those locally, but src/pwa/register.ts refuses to
 * register in dev. So this spec plays the part of that worker: every file the
 * dev server sent during the online load is kept, and while offline the same
 * files are answered from memory. Everything else — every server function and
 * every call to the backend — fails the way an offline request does. The app
 * code under test is the code that ships; only where its files come from
 * changes.
 *
 * Runs with `npm run test:viewports:cases`. Locally:
 *     npx playwright test schedule-offline-keeps-the-saved-day
 */
import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { installSignedInSession } from "./fixtures/session";
import { installStubBackend } from "./fixtures/stub-backend";
import * as fx from "./fixtures/dataset";
import { FIRST_PAINT_MS } from "./fixtures/first-paint";
import {
  measurePageOverflow,
  findControlsOffTheSide,
  findSilentlyClippedText,
  findControlsUnder44px,
} from "./rules";

// ── The fixture: one stop today, with a technician ──────────────────────────

const TECH = fx.STAFF[1];
const base = fx.visitsBetween(fx.TODAY, fx.TODAY)[0] as Record<string, unknown> & {
  clients: { display_name: string };
};
const CLIENT_NAME = String(base.clients.display_name);
const STOP = {
  ...base,
  id: "77777777-0000-4000-8000-000000001339",
  scheduled_on: fx.TODAY,
  status: "scheduled",
  assigned_staff_id: TECH.id,
  staff: { display_name: TECH.display_name },
};

// ── Playing the part of the service worker ──────────────────────────────────

type Kept = { status: number; headers: Record<string, string>; body: Buffer };

/** Keep every file the dev server sends. Server functions are answers, not
 *  files, and are never kept. */
function keepTheShell(page: Page): { kept: Map<string, Kept>; settled: () => Promise<void> } {
  const kept = new Map<string, Kept>();
  const pending: Promise<void>[] = [];
  page.on("response", (res) => {
    const url = new URL(res.url());
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") return;
    if (url.pathname.startsWith("/_serverFn/")) return;
    if (res.status() >= 300) return;
    pending.push(
      res
        .body()
        .then((body) => {
          // Only the type is replayed. The body arrives decoded, so the
          // wire headers (compression, length, keep-alive) no longer describe
          // it, and a multi-valued one comes back joined with a newline,
          // which Chromium refuses as a header value and aborts the load.
          const type = res.headers()["content-type"];
          const headers: Record<string, string> = type ? { "content-type": type } : {};
          kept.set(res.url(), { status: res.status(), headers, body });
        })
        .catch(() => {
          /* a response the page threw away before it was read */
        }),
    );
  });
  return { kept, settled: async () => void (await Promise.all(pending)) };
}

/** Offline: the kept files answer from memory, and everything else fails as
 *  an offline request does. Registered last, so it runs before the stubs. */
async function goOffline(context: BrowserContext, kept: Map<string, Kept>) {
  await context.setOffline(true);
  // Chromium's offline emulation cuts the network for the next document but
  // does not carry `navigator.onLine === false` into it: after the reload the
  // page reads `true` with no connection at all (measured 2026-12-10), and
  // the board says "Couldn't refresh" instead of "Offline". A phone opened in
  // a dead zone reports false from its first script, so this does too.
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "onLine", { configurable: true, get: () => false });
  });
  await context.route("**/*", (route) => {
    const hit = kept.get(route.request().url());
    if (hit) return route.fulfill({ status: hit.status, headers: hit.headers, body: hit.body });
    return route.abort("internetdisconnected");
  });
}

// ── The spec ────────────────────────────────────────────────────────────────

const SIZES = [
  { width: 1280, label: "1280 · laptop" },
  { width: 768, label: "768 · tablet portrait" },
  { width: 390, label: "390 · phone" },
];

for (const s of SIZES) {
  test.describe(s.label, () => {
    test.use({
      viewport: { width: s.width, height: 900 },
      isMobile: s.width < 768,
      hasTouch: s.width < 768,
      deviceScaleFactor: 2,
    });

    test("reopened offline, today's stop is still in its tech's lane", async ({
      page,
      context,
    }) => {
      await installSignedInSession(context, {
        "routes.viewMode": "board",
        "routes.range": "today",
      });
      await installStubBackend(context, {
        role: "owner",
        overrides: { listVisitsForDay: () => ({ visits: [STOP] }) },
      });
      const shell = keepTheShell(page);

      // From md up the board draws a lane per tech. Below md it is the day
      // list (src/components/schedule/MobileDayList.tsx): one <section> per
      // tech, headed with the tech's name, and that section is the lane.
      const lane =
        s.width >= 768
          ? page
              .locator("[data-lane-header]")
              .filter({ has: page.locator("[data-lane-title]", { hasText: TECH.display_name }) })
              .locator("..")
          : page.locator("section").filter({ hasText: TECH.display_name });

      // Online: the day loads, and the stop is in its tech's lane.
      await page.goto("/routes");
      await expect(lane.getByText(CLIENT_NAME).first()).toBeVisible({ timeout: FIRST_PAINT_MS });
      await expect(page.getByText(/Offline: saved copy/)).toHaveCount(0);
      await shell.settled();

      // Offline, reopened.
      await goOffline(context, shell.kept);
      await page.reload();

      await expect(page.getByText(/Offline: saved copy/)).toBeVisible({
        timeout: FIRST_PAINT_MS,
      });
      await expect(lane.getByText(CLIENT_NAME).first()).toBeVisible();
      await expect(page.getByText(/Couldn't refresh/)).toHaveCount(0);
      await expect(page.getByText(/Couldn't load this day/)).toHaveCount(0);
      await expect(page.getByText(/No visits/)).toHaveCount(0);

      const { scrollW, innerW } = await measurePageOverflow(page);
      expect(scrollW, `${s.label}: page scrolls sideways`).toBeLessThanOrEqual(innerW + 1);
      expect(await findControlsOffTheSide(page)).toEqual([]);
      expect(await findSilentlyClippedText(page)).toEqual([]);
      if (s.width < 768) expect(await findControlsUnder44px(page)).toEqual([]);
    });
  });
}
