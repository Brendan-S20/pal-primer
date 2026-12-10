/**
 * Public pages when a REFETCH fails (#1397-#1400, in a real browser).
 *
 * A page that already has its data and then fails to fetch it again -- a
 * return to the tab after a while, with the connection gone or the server
 * down -- must keep what it shows. Before #1402 and #1403 it swapped the whole
 * page (or a card) for its first-load error: the booking form for "This page
 * isn't available" with everything typed in it gone, the live map for "This
 * page could not be loaded", the portal for "We can't load your account right
 * now". Those fixes were tested in vitest only; this opens the pages.
 *
 * How a refetch is made here, without waiting minutes of real time:
 *   - the browser's Date is pinned (`page.clock.setFixedTime`) and then moved
 *     forward, so React Query sees the data as old as the case needs (the
 *     booking form is fresh for 5 minutes, the portal for 30 seconds);
 *   - a `visibilitychange` on window is what React Query's focusManager
 *     listens for, so that is "coming back to the tab";
 *   - the read under test then answers 500 (StubRefusal) from then on.
 * Timers still run on real time, so the app's own retries (none for the
 * booking form and the portal context, one for tracking, three for the
 * portal's lists, about 7s) happen as they would.
 *
 * ── WHICH PARTS NEED WHICH PR ─────────────────────────────────────────────
 *
 * Each test's title names the PR it needs. On main 67d98181:
 *   [needs #1402]  booking link, tracking, portal shell -- FAIL on main.
 *   [needs #1403]  portal billing invoices and visits cards -- FAIL on main.
 *   [main]         a revoked portal link shows "This link has expired", on
 *                  first load and when a refetch says so -- PASS on main, and
 *                  must keep passing with both PRs (a refetch that ANSWERS
 *                  valid:false is not a failure and must not be kept).
 * Merge this after #1402 and #1403. The name puts it in
 * `npm run test:viewports:cases` (the "the-half-of-the-product-the-customer-
 * uses" filter), so package.json is unchanged. Locally:
 *     npx playwright test the-half-of-the-product-the-customer-uses-when-a-refetch-fails
 */
import { test, expect, type Page } from "@playwright/test";
import { installStubBackend, PORTAL_STUBS, StubRefusal } from "./fixtures/stub-backend";
import {
  PORTAL_SLUG,
  PORTAL_TOKEN,
  PORTAL_CLIENT_NAME,
  TRACKING_TOKENS,
  TRACKING_TECH_NAME,
} from "./fixtures/portal-dataset";

const PORTAL = `/portal/${PORTAL_SLUG}/${PORTAL_TOKEN}`;
const PORTAL_DOWN = "We can't load your account right now";
const CARD_FAILED = "This is on our side. Nothing about your service has changed.";
const EXPIRED = "This link has expired";

/** The stub's answer, called the way the fixture does. */
function stubbed(name: string, args: Record<string, unknown>) {
  const stub = PORTAL_STUBS[name];
  return typeof stub === "function" ? (stub as (a: typeof args) => unknown)(args) : stub;
}

/** Leave the tab for `ms` and come back: Date moves on, then the page is
 *  told it is visible again. */
async function comeBackAfter(page: Page, start: number, ms: number) {
  await page.clock.setFixedTime(start + ms);
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
}

/** Wait until `count()` reaches `n` (the failed refetch and its retries have
 *  all been asked), then give the page a moment to draw what follows. */
async function waitForCalls(page: Page, count: () => number, n: number, what: string) {
  await expect
    .poll(count, { message: `${what} was refetched`, timeout: 20_000 })
    .toBeGreaterThanOrEqual(n);
  await page.waitForTimeout(1_500);
}

for (const width of [390, 1280]) {
  test.describe(`${width}px`, () => {
    test.use({
      viewport: { width, height: 900 },
      hasTouch: width < 768,
      isMobile: width < 768,
      deviceScaleFactor: 2,
    });

    test("[needs #1402] booking link: a failed refetch keeps the form and what was typed", async ({
      page,
    }) => {
      const start = Date.now();
      await page.clock.setFixedTime(start);
      let failing = false;
      let calls = 0;
      await installStubBackend(page, {
        portal: true,
        overrides: {
          getPublicSignupForm: (args) => {
            calls += 1;
            if (failing) throw new StubRefusal("upstream request timed out");
            return stubbed("getPublicSignupForm", args);
          },
        },
      });
      await page.goto(`/signup/${PORTAL_SLUG}`, { waitUntil: "domcontentloaded" });
      await expect(page.getByLabel("Full name *")).toBeVisible({ timeout: 30_000 });

      await page.getByLabel("Full name *").fill("Anneliese Okonkwo-Vandermeer");
      await page.getByLabel("Email *").fill("anneliese.okonkwo.vandermeer@example.com");
      await page.getByLabel("Street address").fill("4417 North Francisco Avenue, Garden Unit");

      // Six minutes away (the form is fresh for five), back with the server down.
      failing = true;
      const before = calls;
      await comeBackAfter(page, start, 6 * 60_000);
      await waitForCalls(page, () => calls, before + 1, "the booking form");

      await expect(page.getByText("This page isn't available")).toHaveCount(0);
      await expect(page.getByLabel("Full name *")).toHaveValue("Anneliese Okonkwo-Vandermeer");
      await expect(page.getByLabel("Email *")).toHaveValue(
        "anneliese.okonkwo.vandermeer@example.com",
      );
      await expect(page.getByLabel("Street address")).toHaveValue(
        "4417 North Francisco Avenue, Garden Unit",
      );
    });

    test("[needs #1402] tracking: a failed poll keeps the map and its headline", async ({
      page,
    }) => {
      const start = Date.now();
      await page.clock.setFixedTime(start);
      let failing = false;
      let calls = 0;
      await installStubBackend(page, {
        portal: true,
        overrides: {
          getPublicTracking: (args) => {
            calls += 1;
            if (failing) throw new StubRefusal("upstream request timed out");
            return stubbed("getPublicTracking", args);
          },
        },
      });
      await page.goto(`/track/${TRACKING_TOKENS.en_route}`, { waitUntil: "domcontentloaded" });
      const headline = page.getByRole("heading", { name: `${TRACKING_TECH_NAME} is on the way` });
      await expect(headline).toBeVisible({ timeout: 30_000 });

      // The page refetches on every return (refetchOnWindowFocus: true), the
      // same request its 30s poll makes; it retries once.
      failing = true;
      const before = calls;
      await comeBackAfter(page, start, 45_000);
      await waitForCalls(page, () => calls, before + 2, "the tracking poll");

      await expect(page.getByText("This page could not be loaded")).toHaveCount(0);
      await expect(headline).toBeVisible();
      expect(await page.title()).not.toContain("Couldn't load tracking");
    });

    test("[needs #1402] portal shell: a failed context and client refetch keeps the portal", async ({
      page,
    }) => {
      const start = Date.now();
      await page.clock.setFixedTime(start);
      let failing = false;
      const calls = { context: 0, client: 0 };
      await installStubBackend(page, {
        portal: true,
        overrides: {
          portalContext: (args) => {
            calls.context += 1;
            if (failing) throw new StubRefusal("upstream request timed out");
            return stubbed("portalContext", args);
          },
          portalGetClient: (args) => {
            calls.client += 1;
            if (failing) throw new StubRefusal("upstream request timed out");
            return stubbed("portalGetClient", args);
          },
        },
      });
      await page.goto(PORTAL, { waitUntil: "domcontentloaded" });
      await expect(page.getByText(PORTAL_CLIENT_NAME).first()).toBeVisible({ timeout: 30_000 });

      failing = true;
      const before = { ...calls };
      await comeBackAfter(page, start, 60_000);
      // The context is not retried; the client read is, three times.
      await waitForCalls(page, () => calls.context, before.context + 1, "the portal context");
      await waitForCalls(page, () => calls.client, before.client + 4, "the client");

      await expect(page.getByText(PORTAL_DOWN)).toHaveCount(0);
      await expect(page.getByText(PORTAL_CLIENT_NAME).first()).toBeVisible();
    });

    for (const c of [
      {
        label: "billing invoices",
        path: "/billing",
        fn: "portalListInvoices",
        shown: /INV-10427/,
      },
      {
        label: "visits",
        path: "/visits",
        fn: "portalListUpcomingVisits",
        shown: /Northwood Meadowbrook/,
      },
    ] as const) {
      test(`[needs #1403] portal ${c.label}: a failed refetch keeps the card`, async ({ page }) => {
        const start = Date.now();
        await page.clock.setFixedTime(start);
        let failing = false;
        let calls = 0;
        await installStubBackend(page, {
          portal: true,
          overrides: {
            [c.fn]: (args) => {
              calls += 1;
              if (failing) throw new StubRefusal("upstream request timed out");
              return stubbed(c.fn, args);
            },
          },
        });
        await page.goto(PORTAL + c.path, { waitUntil: "domcontentloaded" });
        await expect(page.getByText(c.shown).first()).toBeVisible({ timeout: 30_000 });

        // First load came from the context's bundle; the return is the
        // card's own read, which fails and is retried three times.
        failing = true;
        const before = calls;
        await comeBackAfter(page, start, 60_000);
        await waitForCalls(page, () => calls, before + 4, `the ${c.label} read`);

        await expect(page.getByText(CARD_FAILED)).toHaveCount(0);
        await expect(page.getByText(c.shown).first()).toBeVisible();
        await expect(page.getByText(PORTAL_DOWN)).toHaveCount(0);
      });
    }

    test("[main] portal: a revoked link shows the expired card, first load and on refetch", async ({
      page,
    }) => {
      const start = Date.now();
      await page.clock.setFixedTime(start);
      let revoked = true;
      const revokedAnswer = { verified: false, valid: false, channels: [], branding: null };
      await installStubBackend(page, {
        portal: true,
        overrides: {
          portalContext: (args) => (revoked ? revokedAnswer : stubbed("portalContext", args)),
        },
      });

      // Revoked before it was opened.
      await page.goto(PORTAL, { waitUntil: "domcontentloaded" });
      await expect(page.getByText(EXPIRED)).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(PORTAL_CLIENT_NAME)).toHaveCount(0);
      await expect(page.getByText(PORTAL_DOWN)).toHaveCount(0);

      // Open, then revoked while the tab was away: the answer is an answer,
      // not a failure, so the portal must not be kept on screen.
      revoked = false;
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(page.getByText(PORTAL_CLIENT_NAME).first()).toBeVisible({ timeout: 30_000 });
      revoked = true;
      await comeBackAfter(page, start, 60_000);
      await expect(page.getByText(EXPIRED)).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText(PORTAL_CLIENT_NAME)).toHaveCount(0);
    });
  });
}
