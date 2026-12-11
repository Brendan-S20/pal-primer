/**
 * A booking link whose form lookup FAILS (#1401, in a real browser).
 *
 * /signup/:slug has three answers to "which business is this?", and before
 * #1423 the page showed two of them the same way:
 *   - the server says there is no business on this address: "This page isn't
 *     available" (right; the link is wrong or renamed);
 *   - the lookup never got an answer (the connection dropped, the request
 *     was cut off): ALSO "This page isn't available" -- telling a customer a
 *     link that works is gone. #1423 says "This page didn't load." instead;
 *   - a lookup that fails AGAIN with the form already on screen (a refetch):
 *     keeps the form (#1402).
 * #1423 was tested in vitest only; this opens the page.
 *
 * How the lookup fails here: the dev server behind the sweeps has no
 * database, so the server-side lookup fails and the BROWSER asks again (see
 * the loader in src/routes/signup.$slug.tsx). That browser request, to the
 * getPublicSignupForm server function, is aborted with `route.abort` -- a
 * network failure, no response at all, not a 500.
 *
 * ── WHICH PARTS NEED WHICH PR ─────────────────────────────────────────────
 *
 * Each test's title names the PR it needs. On main 2be8dd20:
 *   [needs #1423]  a lookup that never answered says "This page didn't
 *                  load." -- FAIL on main (it says "This page isn't
 *                  available").
 *   [main]         a slug the server says does not exist is "This page isn't
 *                  available"; a refetch cut off with the form on screen
 *                  keeps the form -- PASS on main, and must keep passing.
 * Merge this after #1423. The name puts it in `npm run test:viewports:cases`
 * (the "the-half-of-the-product-the-customer-uses" filter), so package.json is
 * unchanged. Locally:
 *     npx playwright test the-half-of-the-product-the-customer-uses-when-a-booking-link-does-not-load
 */
import { test, expect, type Page, type Route } from "@playwright/test";
import { installStubBackend, PORTAL_STUBS } from "./fixtures/stub-backend";
import { PORTAL_SLUG } from "./fixtures/portal-dataset";

const DID_NOT_LOAD = "This page didn't load.";
const TRY_AGAIN = "Check your connection and try again.";
const UNAVAILABLE = "This page isn't available";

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

/** Cut off every browser request for the booking form while `cut()` says
 *  so; everything else goes on to the stub backend. A page route is matched
 *  before the context routes installStubBackend registers. Returns how many
 *  were cut off. */
async function cutOffFormLookup(page: Page, cut: () => boolean) {
  const aborted = { count: 0 };
  await page.route("**/_serverFn/**", async (route) => {
    if (cut() && serverFnName(route) === "getPublicSignupForm") {
      aborted.count += 1;
      return route.abort("internetdisconnected");
    }
    return route.fallback();
  });
  return aborted;
}

for (const width of [390, 1280]) {
  test.describe(`${width}px`, () => {
    test.use({
      viewport: { width, height: 900 },
      hasTouch: width < 768,
      isMobile: width < 768,
      deviceScaleFactor: 2,
    });

    test("[needs #1423] booking link: a lookup that never answered says it didn't load", async ({
      page,
    }) => {
      await installStubBackend(page, { portal: true });
      const aborted = await cutOffFormLookup(page, () => true);
      await page.goto(`/signup/${PORTAL_SLUG}`, { waitUntil: "domcontentloaded" });

      await expect
        .poll(() => aborted.count, { message: "the form lookup was cut off", timeout: 30_000 })
        .toBeGreaterThanOrEqual(1);
      await expect(page.getByRole("heading", { level: 1, name: DID_NOT_LOAD })).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByText(TRY_AGAIN)).toBeVisible();
      await expect(page.getByText(UNAVAILABLE)).toHaveCount(0);
      await expect(page.getByLabel("Full name *")).toHaveCount(0);
      await expect(page.locator("form")).toHaveCount(0);
    });

    test("[main] booking link: a slug the server says does not exist is unavailable", async ({
      page,
    }) => {
      await installStubBackend(page, {
        portal: true,
        overrides: { getPublicSignupForm: () => null },
      });
      await page.goto("/signup/no-such-business-xyz", { waitUntil: "domcontentloaded" });

      await expect(page.getByText(UNAVAILABLE)).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(DID_NOT_LOAD)).toHaveCount(0);
      await expect(page.getByLabel("Full name *")).toHaveCount(0);
    });

    test("[main] booking link: a refetch cut off with the form on screen keeps the form", async ({
      page,
    }) => {
      const start = Date.now();
      await page.clock.setFixedTime(start);
      let calls = 0;
      let failing = false;
      await installStubBackend(page, {
        portal: true,
        overrides: {
          getPublicSignupForm: (args) => {
            calls += 1;
            return stubbed("getPublicSignupForm", args);
          },
        },
      });
      const aborted = await cutOffFormLookup(page, () => failing);
      await page.goto(`/signup/${PORTAL_SLUG}`, { waitUntil: "domcontentloaded" });
      await expect(page.getByLabel("Full name *")).toBeVisible({ timeout: 30_000 });
      expect(calls).toBeGreaterThanOrEqual(1);

      await page.getByLabel("Full name *").fill("Anneliese Okonkwo-Vandermeer");

      // Six minutes away (the form is fresh for five), back with no connection.
      failing = true;
      await page.clock.setFixedTime(start + 6 * 60_000);
      await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
      await expect
        .poll(() => aborted.count, { message: "the refetch was cut off", timeout: 20_000 })
        .toBeGreaterThanOrEqual(1);
      await page.waitForTimeout(1_500);

      await expect(page.getByText(DID_NOT_LOAD)).toHaveCount(0);
      await expect(page.getByText(UNAVAILABLE)).toHaveCount(0);
      await expect(page.getByLabel("Full name *")).toHaveValue("Anneliese Okonkwo-Vandermeer");
    });
  });
}
