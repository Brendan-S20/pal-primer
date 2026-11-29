/**
 * #1011: signed back in, a tech got My day for Mon Nov 9 with its stops
 * marked missed. The session had ended with /my-day?date=… on screen, the
 * guard held that address, and the password step delivered it.
 */
import { test, expect } from "@playwright/test";
import { installStubBackend } from "./fixtures/stub-backend";
import { SUPABASE_ORIGIN, SWEEP_USER_EMAIL } from "./fixtures/session";

test("signing back in after a bounce off an old day opens My day on today", async ({ page }) => {
  await installStubBackend(page.context(), {
    overrides: { checkEmailAccount: { exists: true } },
  });
  await page
    .context()
    .route(`${SUPABASE_ORIGIN}/rest/v1/rpc/is_platform_admin`, (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: "false" }),
    );
  // The session on the device is gone: the auth server refuses it until the
  // password is given again.
  let signedIn = false;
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

  await page.goto("/my-day?date=2026-11-09");
  await expect(page).toHaveURL(/\/auth/, { timeout: 30_000 });
  await page.waitForFunction(() =>
    Object.keys(document.querySelector("#si-email") ?? {}).some((k) => k.startsWith("__react")),
  );
  await page.locator("#si-email").pressSequentially(SWEEP_USER_EMAIL);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.locator("#si-pw").fill("correct horse battery staple");
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page.getByRole("heading", { name: "My day" }).first()).toBeVisible({
    timeout: 30_000,
  });
  await expect(page).toHaveURL(/\/my-day$/);
  // The day on screen, not just the address.
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  await expect(page.locator('input[type="date"]:visible').first()).toHaveValue(today);
  await page.screenshot({ path: test.info().outputPath("after-sign-in.png") });
});
