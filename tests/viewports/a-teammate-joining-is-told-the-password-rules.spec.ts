/**
 * #807 follow-up (Product should-fix on #810): the form a teammate joins
 * from, in a real browser.
 *
 *   - The invitation link, /get-started?invite=… (JoinTeamPage). A staff
 *     invite (dispatcher, tech, manager) lands here from /invite/:token and
 *     /auth?invite=….
 *
 * It asks for no password any more: the teammate sets one from the emailed
 * link. The rules they are told then are measured on /reset-password
 * (a-weak-password-is-named-before-continue.spec.ts). Here, at four widths
 * with touch on below 1280: no password field, nothing secret sent, and
 * "Check your email" says to open the invitation again on another device.
 *
 * Every state is asserted on screen before it is measured.
 */
import { test, expect, type Page } from "@playwright/test";
import { installStubBackend } from "./fixtures/stub-backend";
import { findControlsOffTheSide, findControlsUnder44px, measurePageOverflow } from "./rules";

const INVITED_EMAIL = "dispatch.lead@houndstack-sweep.test";
const NAME = "Dee Spatcher-Okonkwo";
const BUSINESS = "Great Lakes Yard Patrol";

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

    test("the invitation link: no password asked, and it ends on Check your email", async ({
      page,
    }) => {
      const sent: unknown[] = [];
      await installStubBackend(page.context(), {
        overrides: {
          lookupInviteByToken: {
            ok: true,
            kind: "staff",
            email: INVITED_EMAIL,
            organization_name: BUSINESS,
            role: "dispatcher",
            role_label: "Dispatcher",
          },
          registerAccount: (args: unknown) => {
            sent.push(args);
            return { ok: true, confirmEmail: true };
          },
        },
      });
      await page.goto("/get-started?invite=sweep-invite-token");
      const join = page.getByRole("button", { name: "Create account and join" });
      await expect(page.getByRole("heading", { name: `Join ${BUSINESS}` })).toBeVisible({
        timeout: 20_000,
      });
      await hydrated(page, "#gs-name");
      await expect(page.locator("#gs-email")).toHaveValue(INVITED_EMAIL);
      await expect(page.locator('input[type="password"]')).toHaveCount(0);
      await expect(page.getByText("email you a link to set your password")).toBeVisible();
      await measured(page, "invite join, nothing typed");

      await page.locator("#gs-name").fill(NAME);
      await expect(join).toBeEnabled();
      await join.click();

      await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.locator("[data-check-email]")).toContainText(INVITED_EMAIL);
      await expect(page.locator("[data-check-email]")).toContainText(
        "open your invitation link again",
      );
      expect(JSON.stringify(sent)).toContain(NAME);
      expect(JSON.stringify(sent)).not.toMatch(/password|sweep-invite-token/i);
      await measured(page, "invite join, check your email");
    });
  });
}
