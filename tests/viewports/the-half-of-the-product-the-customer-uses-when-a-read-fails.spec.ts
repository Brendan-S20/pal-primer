/**
 * The customer portal when one of its reads fails (#1350, in a real browser).
 *
 * #1350 gave the portal's lists an error state: a read that fails says "This
 * is on our side. Nothing about your service has changed." with a Retry,
 * instead of rendering `data ?? []` as "No visits scheduled", "No invoices
 * yet" or "No dogs on file yet" -- a customer told their dogs are gone
 * because a request timed out. It was tested in happy-dom only.
 *
 * Here each read fails until Retry is tapped, at 390 (touch) and 1280:
 *   - while the read is retried, placeholder rows show and the empty-state
 *     line never does;
 *   - the error text and Retry show, and the page's empty-state line does not;
 *   - the overflow, clipped-text and (on touch) 44px rules hold with the
 *     error card on the page;
 *   - Retry brings the data back.
 *
 * ── TWO THINGS THE PORTAL DOES THAT SHAPE THIS FILE ───────────────────────
 *
 *  1. The first load is one call. portalContext answers `home` (visits,
 *     invoices, dogs, requests, ...) and portal-ui seeds each query from it,
 *     so the single read under test is never fetched on its own. Each case
 *     therefore drops its part from `home`; the query then fetches itself, and
 *     that fetch is the one that fails.
 *
 *  2. The app retries a failed read three times (router.tsx: React Query's
 *     default, about 1s + 2s + 4s) before it is an error. "Fail once" would be
 *     absorbed by that retry and the error state never drawn, so the read
 *     fails until the customer taps Retry, and succeeds from then on.
 *
 * Runs with `npm run test:viewports:cases`: the name is picked up by the
 * existing "the-half-of-the-product-the-customer-uses" filter, so package.json
 * is unchanged. Locally:
 *     npx playwright test the-half-of-the-product-the-customer-uses-when-a-read-fails
 */
import { test, expect, type Page } from "@playwright/test";
import { installStubBackend, PORTAL_STUBS, StubRefusal } from "./fixtures/stub-backend";
import { PORTAL_SLUG, PORTAL_TOKEN, PORTAL_CLIENT_NAME } from "./fixtures/portal-dataset";
import {
  measurePageOverflow,
  findControlsOffTheSide,
  findSilentlyClippedText,
  findControlsUnder44px,
} from "./rules";

const BASE = `/portal/${PORTAL_SLUG}/${PORTAL_TOKEN}`;
const FAILED = "This is on our side. Nothing about your service has changed.";

const CASES = [
  {
    label: "visits on home",
    path: "",
    part: "visits",
    fn: "portalListUpcomingVisits",
    empty: "No visits scheduled",
    // Only drawn on the next-visit card, which needs the visits.
    back: /Manage visits/,
  },
  {
    label: "the visits page",
    path: "/visits",
    part: "visits",
    fn: "portalListUpcomingVisits",
    empty: "No visits scheduled yet",
    // The address line the upcoming list draws over its rows.
    back: /Northwood Meadowbrook/,
  },
  {
    label: "invoices on billing",
    path: "/billing",
    part: "invoices",
    fn: "portalListInvoices",
    empty: "No invoices yet",
    back: /INV-10427/,
  },
  {
    label: "dogs on property",
    path: "/property",
    part: "dogs",
    fn: "portalListDogs",
    empty: "No dogs on file yet",
    back: /Marzipan/,
  },
  {
    label: "requests",
    path: "/requests",
    part: "requests",
    fn: "portalListMyRequests",
    empty: "Nothing here yet",
    back: /The strip behind the shed/,
  },
] as const;

async function expectSound(page: Page, width: number, label: string) {
  const { scrollW, innerW } = await measurePageOverflow(page);
  expect(scrollW, `${label}: the page scrolls sideways`).toBeLessThanOrEqual(innerW + 1);
  expect(await findControlsOffTheSide(page), `${label}: a control is off the side`).toEqual([]);
  expect(await findSilentlyClippedText(page), `${label}: text is cut off`).toEqual([]);
  if (width < 768) {
    expect(await findControlsUnder44px(page), `${label}: a control under 44px`).toEqual([]);
  }
}

for (const width of [390, 1280]) {
  test.describe(`${width}px`, () => {
    test.use({
      viewport: { width, height: 900 },
      hasTouch: width < 768,
      isMobile: width < 768,
      deviceScaleFactor: 2,
    });

    for (const c of CASES) {
      test(`${c.label}: a failed read says so, never empty, and Retry brings it back`, async ({
        page,
      }) => {
        test.setTimeout(90_000);
        let failing = true;
        let calls = 0;
        const context = PORTAL_STUBS.portalContext as (a: Record<string, unknown>) => {
          home?: Record<string, unknown>;
        };
        await installStubBackend(page, {
          portal: true,
          overrides: {
            // Leave this read out of the first-load bundle so it fetches itself.
            portalContext: (args) => {
              const answer = context(args);
              if (answer.home) {
                const home = { ...answer.home };
                delete home[c.part];
                return { ...answer, home };
              }
              return answer;
            },
            [c.fn]: (args) => {
              calls += 1;
              if (failing) throw new StubRefusal("upstream request timed out");
              const stub = PORTAL_STUBS[c.fn];
              return typeof stub === "function" ? stub(args) : stub;
            },
          },
        });

        await page.goto(BASE + c.path, { waitUntil: "domcontentloaded" });
        await expect(page.getByText(PORTAL_CLIENT_NAME).first()).toBeVisible({ timeout: 30_000 });

        // Until the error lands -- about 7s of retries -- the empty-state line
        // must never be drawn in its place: the list shows placeholder rows
        // (PortalListLoading) instead. Before them a customer read "No
        // invoices yet" for the whole retry, at every one of these spots.
        const failed = page.getByText(FAILED);
        const emptyLine = page.getByText(c.empty, { exact: true });
        let emptyWhileRetrying = false;
        let placeholderShown = false;
        const until = Date.now() + 30_000;
        while (Date.now() < until && !(await failed.isVisible())) {
          if (await emptyLine.isVisible()) emptyWhileRetrying = true;
          if (await page.locator('[aria-busy="true"] .hs-skeleton').first().isVisible())
            placeholderShown = true;
          await page.waitForTimeout(100);
        }
        expect(emptyWhileRetrying, "the empty-state line showed while retrying").toBe(false);
        expect(placeholderShown, "placeholder rows showed while retrying").toBe(true);

        // The failure state.
        await expect(failed).toBeVisible();
        await expect(
          page.getByText("Try again in a minute, or reply to any of our texts or emails.").first(),
        ).toBeVisible();
        const retry = page.getByRole("button", { name: "Retry", exact: true });
        await expect(retry).toBeVisible();
        await expect(emptyLine).toHaveCount(0);
        await expect(page.getByText(c.back)).toHaveCount(0);
        expect(calls, "the read was fetched on its own, not from the bundle").toBeGreaterThan(0);
        await page.waitForTimeout(300);
        await expectSound(page, width, `${c.label} @${width} failed`);

        // Retry, now that the server answers.
        failing = false;
        await retry.click();
        await expect(page.getByText(c.back).first()).toBeVisible({ timeout: 15_000 });
        await expect(failed).toHaveCount(0);
        await expect(emptyLine).toHaveCount(0);
      });
    }
  });
}
