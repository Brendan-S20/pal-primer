/**
 * A portal read that failed on the server, in a real browser (#1435, #1437,
 * #1446; server fixes in #1444 and #1449).
 *
 * Before #1444, a failed `portal_sessions` read made portalContext answer
 * "not verified", so a signed-in customer was sent to "Verify it's you".
 * Before #1449, a failed walks read made portalListWalks answer an empty list,
 * so the visits page drew no walk reports and said nothing. After them, both
 * server functions throw the portal's existing failure sentence. This spec
 * pins what the customer then sees, and that a truly signed-out customer is
 * still asked to sign in:
 *
 *   - portalContext refused (#1444's answer) -> "We can't load your account
 *     right now", not "Verify it's you";
 *   - portalListWalks refused (#1449's answer) -> the "Walk reports" section
 *     with the existing PortalLoadFailed card and Retry, not nothing;
 *   - portalListWalks answering an empty list (main's answer to the same
 *     failed read) -> no section and no card, which is why #1449 is needed;
 *   - portalContext answering "not verified" (a signed-out customer, and main's
 *     answer to a failed session read) -> "Verify it's you".
 *
 * ── WHAT THIS CAN AND CANNOT SHOW ─────────────────────────────────────────
 *
 * The stub backend answers every server function at the browser, so the
 * server code #1444 and #1449 change never runs here: the stub plays the
 * server's answer. Every case therefore passes on main as well (the page
 * already draws a refused call as a failure, #1283 and #1347). What fails on
 * main is the server's choice of answer, which Lin's vitest files in #1444 and
 * #1449 cover. Each title says which server's answer it plays. Locally:
 *     npx playwright test the-half-of-the-product-the-customer-uses-when-a-portal-read-fails
 */
import { test, expect, type Page } from "@playwright/test";
import { installStubBackend, StubRefusal } from "./fixtures/stub-backend";
import {
  PORTAL_SLUG,
  PORTAL_TOKEN,
  PORTAL_CLIENT_NAME,
  PORTAL_BRANDING,
} from "./fixtures/portal-dataset";

const CANT_LOAD = "We can't load your account right now";
const ON_OUR_SIDE = "This is on our side. Nothing about your service has changed.";
const VERIFY = "Verify it's you";
// What #1444 and #1449 throw (portalFailure, src/lib/portal-error.ts).
const PORTAL_FAILURE =
  "We couldn't finish that. Try again in a minute, or reply to any of our texts or emails.";

const home = `/portal/${PORTAL_SLUG}/${PORTAL_TOKEN}`;
const visits = `${home}/visits`;

const refused = () => {
  throw new StubRefusal(PORTAL_FAILURE);
};

/** The portal's own stubs, with `overrides` answering in their place. */
async function backend(page: Page, overrides: Record<string, unknown>) {
  const calls: Record<string, number> = {};
  const counted: Record<string, unknown> = {};
  for (const [name, stub] of Object.entries(overrides)) {
    counted[name] = (args: Record<string, unknown>) => {
      calls[name] = (calls[name] ?? 0) + 1;
      return typeof stub === "function" ? (stub as (a: typeof args) => unknown)(args) : stub;
    };
  }
  await installStubBackend(page.context(), { portal: true, overrides: counted as never });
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

    test("[#1444's answer] a refused session read can't load the account; it isn't sign-in", async ({
      page,
    }) => {
      const calls = await backend(page, { portalContext: refused });
      await page.goto(home, { waitUntil: "domcontentloaded" });

      await expect(page.getByRole("heading", { level: 1, name: CANT_LOAD })).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByText(ON_OUR_SIDE)).toBeVisible();
      expect(calls.portalContext).toBeGreaterThanOrEqual(1);
      await expect(page.getByRole("heading", { name: VERIFY })).toHaveCount(0);
      await expect(page.getByText(PORTAL_CLIENT_NAME)).toHaveCount(0);
    });

    test("[#1449's answer] a refused walks read shows the failure card under Walk reports", async ({
      page,
    }) => {
      const calls = await backend(page, { portalListWalks: refused });
      await page.goto(visits, { waitUntil: "domcontentloaded" });

      await expect(page.getByText(PORTAL_CLIENT_NAME).first()).toBeVisible({ timeout: 30_000 });
      const section = page.locator("section").filter({
        has: page.getByRole("heading", { level: 2, name: "Walk reports" }),
      });
      await expect(section).toBeVisible({ timeout: 30_000 });
      await expect(section.getByRole("alert")).toContainText(ON_OUR_SIDE);
      await expect(section.getByRole("button", { name: "Retry" })).toBeVisible();
      expect(calls.portalListWalks).toBeGreaterThanOrEqual(1);
    });

    test("[main's answer] an empty walks list draws no section and no card", async ({ page }) => {
      const calls = await backend(page, {
        portalListWalks: { reports: [], upcomingWindows: {} },
      });
      await page.goto(visits, { waitUntil: "domcontentloaded" });

      await expect(page.getByText(PORTAL_CLIENT_NAME).first()).toBeVisible({ timeout: 30_000 });
      await expect.poll(() => calls.portalListWalks ?? 0).toBeGreaterThanOrEqual(1);
      await expect(page.getByRole("heading", { level: 2, name: "Walk reports" })).toHaveCount(0);
      await expect(page.getByText(ON_OUR_SIDE)).toHaveCount(0);
    });

    test("[main] a signed-out customer is still asked to verify", async ({ page }) => {
      const calls = await backend(page, {
        portalContext: { valid: true, verified: false, branding: PORTAL_BRANDING },
      });
      await page.goto(home, { waitUntil: "domcontentloaded" });

      await expect(page.getByRole("heading", { level: 1, name: VERIFY })).toBeVisible({
        timeout: 30_000,
      });
      expect(calls.portalContext).toBeGreaterThanOrEqual(1);
      await expect(page.getByText(CANT_LOAD)).toHaveCount(0);
      await expect(page.getByText(PORTAL_CLIENT_NAME)).toHaveCount(0);
    });
  });
}
