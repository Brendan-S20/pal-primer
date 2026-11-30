/**
 * #807 in a real browser, at the four widths. Brendan, 2026-11-09: "it
 * doesn't tell you that the password is weak til you're all the way through,
 * it should tell you as you try to move from then."
 *

 * tests/a-weak-password-was-only-named-at-the-end.test.tsx drives the same
 * form in happy-dom and proves the behaviour; this measures the states that
 * the public sweep never draws, because it only loads each page as it first
 * paints. Sign-up takes no password any more: it is chosen on
 * /reset-password, from the emailed link. So:
 *
 *   - /reset-password's form itself (the sweep draws only its expired-link
 *     state), with the rules listed, a weak password blocked, and the
 *     server's refusal beside the field;
 *   - where a sign-up confirmation email lands, ?finish=signup, which offers
 *     to send that link and uses no session already on the device.
 *
 * Each state is asserted to be on screen before anything is measured, so a
 * page that drew something else cannot pass by being empty.
 */
import { test, expect, type Page } from "@playwright/test";
import { installStubBackend } from "./fixtures/stub-backend";
import { installSignedInSession, SUPABASE_ORIGIN } from "./fixtures/session";
import { findControlsOffTheSide, findControlsUnder44px, measurePageOverflow } from "./rules";

const LEAKED = "Password is known to be weak and easy to guess, please choose a different one.";
const PASSWORD = "password1234";

const WIDTHS = [
  { width: 360, height: 780 },
  { width: 768, height: 1024 },
  { width: 1280, height: 800 },
  { width: 1920, height: 1080 },
];

async function measured(page: Page, where: string) {
  const { scrollW, innerW } = await measurePageOverflow(page);
  expect(scrollW, `${where}: no sideways page scroll`).toBeLessThanOrEqual(innerW);
  expect(await findControlsOffTheSide(page), `${where}: every control on the page`).toEqual([]);
  if ((page.viewportSize()?.width ?? 0) < 768) {
    expect(await findControlsUnder44px(page), `${where}: 44px controls`).toEqual([]);
  }
}

async function hydrated(page: Page, selector: string) {
  await page.waitForFunction(
    (sel) => Object.keys(document.querySelector(sel) ?? {}).some((k) => k.startsWith("__react")),
    selector,
  );
}

for (const size of WIDTHS) {
  test.describe(`${size.width}px`, () => {
    test.use({ viewport: size, hasTouch: size.width < 1280 });

    test("a sign-up confirmation email lands on an offer to send the link", async ({ page }) => {
      await installStubBackend(page.context());
      await installSignedInSession(page.context());
      await page.goto("/reset-password?finish=signup");
      const send = page.getByRole("button", { name: "Email me the link" });
      await expect(send).toBeVisible({ timeout: 20_000 });
      await expect(page.getByRole("heading", { name: "Set your password" })).toBeVisible();
      await expect(page.getByText("To finish creating your account")).toBeVisible();
      await expect(page.locator('input[type="password"]')).toHaveCount(0);
      await measured(page, "finish signing up");
    });

    test("Reset password: rules before typing, a weak password blocked, a refusal beside the field", async ({
      page,
    }) => {
      await installStubBackend(page.context());
      await installSignedInSession(page.context());
      await page.context().route(`${SUPABASE_ORIGIN}/auth/v1/user`, (route) =>
        route.request().method() === "PUT"
          ? route.fulfill({
              status: 422,
              contentType: "application/json",
              body: JSON.stringify({
                code: 422,
                error_code: "weak_password",
                msg: LEAKED,
                weak_password: { reasons: ["pwned"] },
              }),
            })
          : route.fallback(),
      );
      await page.goto("/reset-password");
      const pw = page.locator("#pw");
      await expect(pw).toBeVisible({ timeout: 20_000 });
      await hydrated(page, "#pw");
      await expect(page.locator("[data-password-rules]")).toContainText("At least 8 characters");
      await measured(page, "reset form, nothing typed");

      await pw.fill("short");
      await page.locator("#pw2").fill("short");
      await expect(page.getByRole("button", { name: "Update password" })).toBeDisabled();
      await expect(page.locator("[data-password-problem]")).toContainText("at least 8 characters");
      await measured(page, "reset form, weak password");

      await pw.fill(PASSWORD);
      await page.locator("#pw2").fill(PASSWORD);
      await page.getByRole("button", { name: "Update password" }).click();
      await expect(page.locator("[data-password-server-error]")).toContainText("known to be weak", {
        timeout: 20_000,
      });
      await expect(pw).toHaveValue(PASSWORD);
      await expect(page.locator("#pw2")).toHaveValue(PASSWORD);
      await expect(page.getByText("This link can't be used.")).toHaveCount(0);
      await measured(page, "reset form, password refused");
    });
  });
}
