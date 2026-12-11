/**
 * A quote link or a tracking link that is wrong, or that did not load
 * (#1428, #1429, in a real browser).
 *
 * getPublicQuote and getPublicTracking refuse a token that isn't a UUID
 * before they read anything. Before #1434 the pages asked anyway, every
 * refusal read as a failed load, and a link cut short or mistyped said "could
 * not be loaded" with a Try again that could never work. #1434 skips the
 * lookup for such a token and shows the page's existing "isn't valid" line.
 * Two answers must not move with it:
 *   - a UUID whose lookup never got an answer (cut off with `route.abort`, no
 *     response at all) still says "could not be loaded";
 *   - a UUID the server says it doesn't know still says "isn't valid".
 *
 * The stub answers a non-UUID token the way the server does (a refusal, 500),
 * so on main the page shows what a customer would see.
 *
 * ── WHICH PARTS NEED WHICH PR ─────────────────────────────────────────────
 *
 * Each test's title names the PR it needs. On main f20e7d91:
 *   [needs #1434]  a malformed token is "isn't valid" and nothing is asked
 *                  -- FAIL on main (it asks, and says "could not be loaded").
 *   [main]         a cut-off lookup is "could not be loaded"; an unknown UUID
 *                  is "isn't valid" -- PASS on main, and must keep passing.
 * Merge this after #1434. The name puts it in `npm run test:viewports:cases`
 * (the "the-half-of-the-product-the-customer-uses" filter), so package.json is
 * unchanged. Locally:
 *     npx playwright test the-half-of-the-product-the-customer-uses-when-a-quote-or-tracking-link-is-wrong
 */
import { test, expect, type Page, type Route } from "@playwright/test";
import { installStubBackend, PORTAL_STUBS, StubRefusal } from "./fixtures/stub-backend";
import { TRACKING_TOKENS } from "./fixtures/portal-dataset";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNKNOWN = "3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d";
const MALFORMED = ["abc", UNKNOWN.slice(0, -1)];

const PAGES = [
  {
    label: "quote link",
    path: "/q/",
    fn: "getPublicQuote",
    cutOffToken: UNKNOWN,
    invalid: "This quote link isn't valid",
    failed: "This quote could not be loaded",
  },
  {
    label: "tracking link",
    path: "/track/",
    fn: "getPublicTracking",
    cutOffToken: TRACKING_TOKENS.en_route,
    invalid: "This tracking link isn't valid",
    failed: "This page could not be loaded",
  },
] as const;

/** The stub's answer, called the way the fixture does. */
function stubbed(name: string, args: Record<string, unknown>) {
  const stub = PORTAL_STUBS[name];
  return typeof stub === "function" ? (stub as (a: typeof args) => unknown)(args) : stub;
}

/** The server function a `/_serverFn/<id>` request calls, by export name. */
function serverFnName(route: Route): string {
  const id = new URL(route.request().url()).pathname.split("/_serverFn/")[1] ?? "";
  try {
    const meta = JSON.parse(Buffer.from(decodeURIComponent(id), "base64url").toString());
    return String(meta.export ?? "").replace(/_createServerFn_handler$/, "");
  } catch {
    return "";
  }
}

/** The stub backend, with `fn` answering as the server does: a token that
 *  isn't a UUID is refused unread. Returns how many times `fn` was asked. */
async function backend(page: Page, fn: string) {
  const calls = { count: 0 };
  await installStubBackend(page, {
    portal: true,
    overrides: {
      [fn]: (args: Record<string, unknown>) => {
        calls.count += 1;
        if (!UUID.test(String(args.token ?? ""))) throw new StubRefusal("Invalid input");
        return stubbed(fn, args);
      },
    },
  });
  return calls;
}

for (const width of [390, 1280]) {
  test.describe(`${width}px`, () => {
    test.use({
      viewport: { width, height: 900 },
      hasTouch: width < 768,
      isMobile: width < 768,
      deviceScaleFactor: 2,
    });

    for (const p of PAGES) {
      test(`[needs #1434] ${p.label}: a malformed token isn't valid, and nothing is asked`, async ({
        page,
      }) => {
        const calls = await backend(page, p.fn);
        for (const token of MALFORMED) {
          await page.goto(`${p.path}${token}`, { waitUntil: "domcontentloaded" });
          await expect(page.getByRole("heading", { level: 1, name: p.invalid })).toBeVisible({
            timeout: 30_000,
          });
          await expect(page.getByText(p.failed)).toHaveCount(0);
        }
        // The page's own one retry would have asked by now.
        await page.waitForTimeout(1_500);
        expect(calls.count, `${p.fn} was asked for a token that can't exist`).toBe(0);
      });

      test(`[main] ${p.label}: a UUID whose lookup is cut off could not be loaded`, async ({
        page,
      }) => {
        await backend(page, p.fn);
        const aborted = { count: 0 };
        await page.route("**/_serverFn/**", async (route) => {
          if (serverFnName(route) === p.fn) {
            aborted.count += 1;
            return route.abort("internetdisconnected");
          }
          return route.fallback();
        });
        await page.goto(`${p.path}${p.cutOffToken}`, { waitUntil: "domcontentloaded" });

        await expect(page.getByRole("heading", { level: 1, name: p.failed })).toBeVisible({
          timeout: 30_000,
        });
        expect(aborted.count).toBeGreaterThanOrEqual(1);
        await expect(page.getByText(p.invalid)).toHaveCount(0);
      });

      test(`[main] ${p.label}: a UUID the server doesn't know isn't valid`, async ({ page }) => {
        const calls = await backend(page, p.fn);
        await page.goto(`${p.path}${UNKNOWN}`, { waitUntil: "domcontentloaded" });

        await expect(page.getByRole("heading", { level: 1, name: p.invalid })).toBeVisible({
          timeout: 30_000,
        });
        expect(calls.count).toBeGreaterThanOrEqual(1);
        await expect(page.getByText(p.failed)).toHaveCount(0);
      });
    }
  });
}
