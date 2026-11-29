/**
 * #1011: signed back in, a tech got My day for Mon Nov 9 with its stops
 * marked missed. The session had ended with /my-day?date=… on screen, the
 * guard held that address, and the password step delivered it.
 */
import { test, expect, type Page } from "@playwright/test";
import { installStubBackend } from "./fixtures/stub-backend";
import { installSignedInSession, SUPABASE_ORIGIN, SWEEP_USER_EMAIL } from "./fixtures/session";

const VISIT = "11111111-1111-4111-8111-111111111111";

/** The stub app, with a session the auth server refuses until the password
 *  is given again (unless it starts out good). `end` ends a good one. */
async function backend(
  page: Page,
  session: { signedIn: boolean },
  overrides: Record<string, unknown> = {},
) {
  let { signedIn } = session;
  await installStubBackend(page.context(), {
    overrides: { checkEmailAccount: { exists: true }, ...overrides },
  });
  await page
    .context()
    .route(`${SUPABASE_ORIGIN}/rest/v1/rpc/is_platform_admin`, (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: "false" }),
    );
  await page.context().route(`${SUPABASE_ORIGIN}/auth/v1/token**`, (route) => {
    if (route.request().url().includes("grant_type=password")) signedIn = true;
    return route.fallback();
  });
  await page.context().route(`${SUPABASE_ORIGIN}/auth/v1/user`, (route) =>
    signedIn
      ? route.fallback()
      : route.fulfill({
          status: 403,
          contentType: "application/json",
          body: JSON.stringify({ code: 403, error_code: "session_not_found", msg: "gone" }),
        }),
  );
  return {
    end: () => {
      signedIn = false;
    },
  };
}

async function signInAgain(page: Page) {
  await expect(page).toHaveURL(/\/auth/, { timeout: 30_000 });
  await page.waitForFunction(() =>
    Object.keys(document.querySelector("#si-email") ?? {}).some((k) => k.startsWith("__react")),
  );
  await page.locator("#si-email").pressSequentially(SWEEP_USER_EMAIL);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.locator("#si-pw").fill("correct horse battery staple");
  await page.getByRole("button", { name: "Sign in" }).click();

  await expectMyDay(page);
}

async function expectMyDay(page: Page) {
  await expect(page.getByRole("heading", { name: "My day" }).first()).toBeVisible({
    timeout: 30_000,
  });
}

const dayOnScreen = (page: Page) => page.locator('input[type="date"]:visible').first();

test("signing back in after a bounce off an old day opens My day on today", async ({ page }) => {
  await backend(page, { signedIn: false });
  await page.goto("/my-day?date=2026-11-09");
  await signInAgain(page);
  await expect(page).toHaveURL(/\/my-day$/);
  // The day on screen, not just the address.
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  await expect(dayOnScreen(page)).toHaveValue(today);
  await page.screenshot({ path: test.info().outputPath("after-sign-in.png") });
});

// What public/push-handlers.js opens for a tapped web notification.
const TAPPED = `/my-day?date=2026-12-02&visit=${VISIT}&tapped=1`;
const NAMED = new RegExp(`/my-day\\?date=2026-12-02&visit=${VISIT}$`);

test("a web notification tapped with an ended session keeps its day and stop", async ({ page }) => {
  await backend(page, { signedIn: false });
  await page.goto(TAPPED);
  await signInAgain(page);
  await expect(page).toHaveURL(NAMED);
  await expect(dayOnScreen(page)).toHaveValue("2026-12-02");
});

test("signed in, a tapped web notification opens its day and drops the flag", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await backend(page, { signedIn: true });
  await installSignedInSession(page.context());
  await page.goto(TAPPED);
  await expectMyDay(page);
  await expect(page).toHaveURL(NAMED);
  await expect(dayOnScreen(page)).toHaveValue("2026-12-02");
  expect(errors).toEqual([]);
});

const ROW_TITLE = "A stop was added to your day";
const ALERTS = {
  listMyNotifications: {
    notifications: [
      {
        id: "aaaa1111-0000-4000-8000-000000000003",
        kind: "route_stop_added",
        title: ROW_TITLE,
        body: null,
        // As src/lib/field-notify.ts myDayLink writes it.
        link: `/my-day?date=2026-12-02&visit=${VISIT}`,
        read_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
      },
    ],
    unread: 0,
  },
};

async function alertsRow(page: Page) {
  await page.goto("/notifications");
  const row = page.getByRole("link", { name: ROW_TITLE });
  await expect(row).toBeVisible({ timeout: 30_000 });
  return row;
}

test("an Alerts row tapped after the session ended keeps its day and stop", async ({ page }) => {
  const session = await backend(page, { signedIn: true }, ALERTS);
  await installSignedInSession(page.context());
  const row = await alertsRow(page);
  // The server starts refusing while the list is on screen.
  session.end();
  await row.click();
  await signInAgain(page);
  await expect(page).toHaveURL(NAMED);
  await expect(dayOnScreen(page)).toHaveValue("2026-12-02");
});

test("signed in, an Alerts row opens its day from the keyboard and drops the flag", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await backend(page, { signedIn: true }, ALERTS);
  await installSignedInSession(page.context());
  const row = await alertsRow(page);
  await row.press("Enter");
  await expectMyDay(page);
  await expect(page).toHaveURL(NAMED);
  await expect(dayOnScreen(page)).toHaveValue("2026-12-02");
  expect(errors).toEqual([]);
});
