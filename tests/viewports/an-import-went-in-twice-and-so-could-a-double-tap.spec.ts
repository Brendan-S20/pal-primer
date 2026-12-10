/**
 * A double tap sends one request, not two (#1416/#1417 portal, #1415 office),
 * in a real browser.
 *
 * Before #1417 the portal's Withdraw never disabled, and Confirm skip / Confirm
 * reschedule disabled only while a late fee waited for its tick. Before #1415
 * the office's blackout Remove and waste-log Delete never disabled. Both PRs
 * were tested by reading source only; this taps the buttons.
 *
 * How: every call to the action's server function is counted and its answer
 * held for HOLD_MS before the stub backend answers it (a route added after
 * installStubBackend runs first, then falls back to it). The button is tapped
 * twice in a row while the first answer is still held. A button that disables
 * on pending swallows the second tap, so the function is called exactly once.
 * The taps are TAP_GAP_MS apart, a quick human double tap. The second is
 * forced: it is a real tap at the button's place whether or not the button
 * is enabled, which is what a thumb does.
 *
 * ── WHICH PARTS NEED WHICH PR ─────────────────────────────────────────────
 *
 * Each test's title names the PR it needs. On main 67d98181:
 *   [needs #1417]  portal Withdraw, Request skip, Request reschedule -- FAIL.
 *   [needs #1415]  /settings/blackouts Remove, /waste-log Delete -- FAIL.
 *   [main]         one tap on Withdraw is one request and says so -- PASS on
 *                  main, and must keep passing with both PRs.
 * Merge this after #1415 and #1417. The name puts it under the existing
 * `an-import-went-in-twice` filter of `npm run test:viewports:cases`, so
 * package.json is unchanged. Locally:
 *     npx playwright test an-import-went-in-twice-and-so-could-a-double-tap
 */
import { test, expect, type Locator, type Page } from "@playwright/test";
import { installSignedInSession } from "./fixtures/session";
import { installStubBackend, type Stub } from "./fixtures/stub-backend";
import { FIRST_PAINT_MS } from "./fixtures/first-paint";
import { PORTAL_SLUG, PORTAL_TOKEN, PORTAL_CLIENT_NAME } from "./fixtures/portal-dataset";

/** How long the first answer is held open: long enough for a second tap. */
const HOLD_MS = 1_500;
/** The gap between the two taps: a quick human double tap. Not 0: a button
 *  disabled on React Query's `isPending` turns off once the query client's
 *  notify task runs (a setTimeout 0 after the click), so a machine-speed
 *  second click a few ms later can still land on #1415's buttons. A finger
 *  is never that quick; a local flag set in the click (#1417) closes it. */
const TAP_GAP_MS = 120;

const BLACKOUT = {
  id: "b1b1b1b1-0000-4000-8000-000000000001",
  blackout_on: "2026-12-24",
  reason: "Christmas Eve, closed for the holiday",
};

/** The server function's name, read from a TanStack Start `_serverFn` URL. */
function serverFnName(url: string): string {
  const id = new URL(url).pathname.split("/_serverFn/")[1] ?? "";
  try {
    const meta = JSON.parse(Buffer.from(decodeURIComponent(id), "base64url").toString());
    return String(meta.export ?? "").replace(/_createServerFn_handler$/, "");
  } catch {
    return "";
  }
}

/** Counts the calls to `name` and holds each answer for HOLD_MS. Must be
 *  installed after installStubBackend, so it runs first and falls back to it. */
async function countAndHold(page: Page, name: string) {
  const seen = { calls: 0, at: [] as number[], tappedAt: 0 };
  await page.context().route("**/_serverFn/**", async (route) => {
    if (serverFnName(route.request().url()) !== name) return route.fallback();
    seen.calls += 1;
    seen.at.push(Date.now());
    await new Promise((r) => setTimeout(r, HOLD_MS));
    return route.fallback();
  });
  return seen;
}

/** Two taps in a row, the second while the first answer is still held. The
 *  page is given a moment to settle first, so nothing still loading can take
 *  the taps for itself. */
async function doubleTap(page: Page, button: Locator, touch: boolean, seen: { tappedAt: number }) {
  await button.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  seen.tappedAt = Date.now();
  if (touch) {
    await button.tap();
    await page.waitForTimeout(TAP_GAP_MS);
    await button.tap({ force: true });
  } else {
    await button.click();
    await page.waitForTimeout(TAP_GAP_MS);
    await button.click({ force: true });
  }
}

/** Wait until every held answer is back, then check how many went out. */
async function expectOneCall(
  page: Page,
  seen: { calls: number; at: number[]; tappedAt: number },
  what: string,
) {
  await expect.poll(() => seen.calls, { message: `${what} was sent` }).toBeGreaterThanOrEqual(1);
  await page.waitForTimeout(HOLD_MS * 2 + 500);
  const when = seen.at.map((t) => `${t - seen.tappedAt}ms`).join(", ");
  expect(
    seen.calls,
    `${what}: requests sent by a double tap (at ${when} after the first tap)`,
  ).toBe(1);
}

async function openPortalVisits(page: Page) {
  await installStubBackend(page.context(), { portal: true });
  await page.goto(`/portal/${PORTAL_SLUG}/${PORTAL_TOKEN}/visits`, {
    waitUntil: "domcontentloaded",
  });
  await expect(page.getByText(PORTAL_CLIENT_NAME).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/is waiting for approval/).first()).toBeVisible({
    timeout: 15_000,
  });
}

async function openOffice(page: Page, path: string, overrides: Record<string, Stub> = {}) {
  await installSignedInSession(page.context());
  await installStubBackend(page.context(), { role: "owner", overrides });
  await page.goto(path, { waitUntil: "domcontentloaded" });
}

for (const width of [390, 1280]) {
  const touch = width < 768;
  test.describe(`${width}px`, () => {
    test.use({
      viewport: { width, height: 900 },
      hasTouch: touch,
      isMobile: touch,
      deviceScaleFactor: 2,
    });

    test("[needs #1417] portal: a double tap on Withdraw request withdraws once", async ({
      page,
    }) => {
      await openPortalVisits(page);
      const seen = await countAndHold(page, "portalWithdrawVisitChange");
      const withdraw = page.getByRole("button", { name: "Withdraw request" }).first();
      await expect(withdraw).toBeVisible();
      await doubleTap(page, withdraw, touch, seen);
      await expect(page.getByText("Request withdrawn").first()).toBeVisible({ timeout: 10_000 });
      await expectOneCall(page, seen, "the withdraw");
    });

    test("[needs #1417] portal: a double tap on Request skip asks once", async ({ page }) => {
      await openPortalVisits(page);
      const seen = await countAndHold(page, "portalRequestSkip");
      // The fourth visit's late window is open: its Skip shows the $25 fee,
      // and the confirm works once the fee is accepted.
      await page.getByRole("button", { name: "Skip", exact: true }).last().click();
      await page
        .getByRole("checkbox", { name: /I understand a \$25\.00 late-change fee applies/ })
        .check();
      const confirm = page.getByRole("button", { name: /^Request skip/ });
      await expect(confirm).toBeEnabled();
      await doubleTap(page, confirm, touch, seen);
      await expectOneCall(page, seen, "the skip");
    });

    test("[needs #1417] portal: a double tap on Request reschedule asks once", async ({ page }) => {
      await openPortalVisits(page);
      const seen = await countAndHold(page, "portalRescheduleVisit");
      await page.getByRole("button", { name: "Reschedule", exact: true }).last().click();
      await page
        .getByRole("checkbox", { name: /I understand a \$10\.00 late-change fee applies/ })
        .check();
      const confirm = page.getByRole("button", { name: /^Request reschedule to/ });
      await expect(confirm).toBeEnabled();
      await doubleTap(page, confirm, touch, seen);
      await expectOneCall(page, seen, "the reschedule");
    });

    test("[needs #1415] office: a double tap on a blackout's Remove removes once", async ({
      page,
    }) => {
      await openOffice(page, "/settings/blackouts", {
        listBlackouts: { blackouts: [BLACKOUT] },
        deleteBlackout: { ok: true },
      });
      await expect(page.getByText(BLACKOUT.reason).first()).toBeVisible({
        timeout: FIRST_PAINT_MS,
      });
      const seen = await countAndHold(page, "deleteBlackout");
      await doubleTap(
        page,
        page.getByRole("button", { name: "Remove", exact: true }).first(),
        touch,
        seen,
      );
      await expectOneCall(page, seen, "the blackout remove");
    });

    test("[needs #1415] office: a double tap on a waste-log Delete deletes once", async ({
      page,
    }) => {
      await openOffice(page, "/waste-log", { deleteManifest: { ok: true } });
      await expect(page.getByText("TKT-2026-0930-0048812-NB-GLENVIEW").first()).toBeVisible({
        timeout: FIRST_PAINT_MS,
      });
      const seen = await countAndHold(page, "deleteManifest");
      await doubleTap(
        page,
        page.getByRole("button", { name: "Delete", exact: true }).first(),
        touch,
        seen,
      );
      await expectOneCall(page, seen, "the waste-log delete");
    });

    test("[main] portal: one tap on Withdraw request is one request, and says so", async ({
      page,
    }) => {
      await openPortalVisits(page);
      const seen = await countAndHold(page, "portalWithdrawVisitChange");
      const withdraw = page.getByRole("button", { name: "Withdraw request" }).first();
      await withdraw.scrollIntoViewIfNeeded();
      if (touch) await withdraw.tap();
      else await withdraw.click();
      await expect(page.getByText("Request withdrawn").first()).toBeVisible({ timeout: 10_000 });
      await expectOneCall(page, seen, "the withdraw");
    });
  });
}
