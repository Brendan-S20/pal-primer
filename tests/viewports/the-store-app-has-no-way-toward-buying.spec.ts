// The iOS and Android apps sell nothing of HoundStack's (src/lib/app-store-billing.ts),
// so nothing in them may lead toward buying: no button or link to Plan & billing
// that exists to buy, and no purchase verb. The plan picker and checkout were
// gated long ago; these are the signposts around them that were not, found by
// a sweep for 1.1 App Review:
//
//   * Settings → Texting, "Add Managed texting to submit": "Add it on Plan &
//     billing" and an "Open Plan & billing" button.
//   * A feature outside the plan (PlanGate): "See plans".
//   * The past-due and canceled banners: "Update payment", "Reactivate".
//   * The trial banner: "Set up billing", and "choose a plan" in its body.
//   * The locked account: "Choose a plan to unlock it", "Ask the owner to subscribe".
//   * The onboarding welcome: "Choose a plan…", "Pick a plan" and the plan stepper.
//   * The past-due and canceled banners for anyone but the owner: "Ask an owner
//     to update the card", "…to reactivate the subscription".
//   * Texting not added: "Set up texting" (to Plan & billing) on Clients, and
//     "…the Managed texting add-on on Plan & billing" on Messages.
//
// Each is RENDERED in a browser that reports itself as iOS, and the same page
// is rendered on the web, where every one of them must still be there.
import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { installSignedInSession } from "./fixtures/session";
import { BASE_STUBS, installStubBackend } from "./fixtures/stub-backend";

const PHONE = { width: 402, height: 874 };
test.use({ viewport: PHONE });

/** Wording that turns a fact about the account into an instruction to buy. */
const PURCHASE =
  /choose a plan|see plans|set up billing|update payment|\breactivate\b|\bsubscribe\b|\bupgrade\b|open plan & billing|add it on plan & billing|pick a plan|add-on on plan & billing|update the card/i;

/** Capacitor answers getPlatform() === "ios" when this bridge exists. */
async function pretendToBeIOS(context: BrowserContext) {
  await context.addInitScript(() => {
    const w = window as unknown as {
      webkit?: { messageHandlers?: Record<string, unknown> };
    };
    w.webkit = w.webkit ?? {};
    w.webkit.messageHandlers = w.webkit.messageHandlers ?? {};
    w.webkit.messageHandlers.bridge = { postMessage: () => {} };
  });
}

async function noPurchasePath(page: Page) {
  const text = await page.locator("body").innerText();
  expect(text, "the iOS app shows a way toward buying").not.toMatch(PURCHASE);
  await expect(page.locator('a[href*="/settings/billing"]:visible')).toHaveCount(0);
}

const NOT_SUBSCRIBED = {
  getTextingRegistration: {
    ...(BASE_STUBS.getTextingRegistration as Record<string, unknown>),
    registration: null,
    live: false,
    subscribed: false,
  },
};
const TRIALING = {
  getTrialState: {
    phase: "trialing",
    daysRemaining: 9,
    endsOn: "2026-12-09",
    restricted: false,
    canManageBilling: true,
  },
};
const LOCKED = {
  getAccountLock: { locked: true, reason: "trial_ended", canChoosePlan: true },
  getTrialState: {
    ...(BASE_STUBS.getTrialState as Record<string, unknown>),
    phase: "expired",
    restricted: true,
  },
};
const TEXTING_NOT_ADDED = {
  getClientTextingAvailability: { available: false, state: "not_added" },
};
const LOCKED_NON_OWNER = {
  getAccountLock: { locked: true, reason: "trial_ended", canChoosePlan: false },
  getTrialState: {
    ...(BASE_STUBS.getTrialState as Record<string, unknown>),
    phase: "expired",
    restricted: true,
    canManageBilling: false,
  },
};

for (const ios of [true, false]) {
  const where = ios ? "iOS app" : "web";

  test.describe(`${where}: the ways toward buying`, () => {
    test.beforeEach(async ({ context }) => {
      if (ios) await pretendToBeIOS(context);
      await installSignedInSession(context);
    });

    test("Settings → Texting, without Managed texting", async ({ page, context }) => {
      await installStubBackend(context, { overrides: NOT_SUBSCRIBED });
      await page.goto("/settings/sms", { waitUntil: "domcontentloaded" });
      const notice = page.getByTestId("texting-addon-needed");
      await expect(notice).toBeVisible({ timeout: 45_000 });
      if (ios) {
        await expect(notice).toContainText("Managed texting is not on this plan");
        await expect(notice).toContainText("You can save them now.");
        await expect(notice.getByRole("link")).toHaveCount(0);
        await noPurchasePath(page);
      } else {
        await expect(notice.getByRole("link", { name: "Open Plan & billing" })).toBeVisible();
        await expect(notice).toContainText("Add it on Plan & billing");
      }
    });

    test("A feature outside the plan", async ({ page, context }) => {
      await installStubBackend(context, {
        overrides: { getMyEntitlements: { tier: "launch" } },
      });
      await page.goto("/analytics", { waitUntil: "domcontentloaded" });
      await page.getByRole("tab", { name: "Cohort retention" }).click({ timeout: 45_000 });
      // The fact stays on both.
      await expect(page.getByText("isn't on your plan").first()).toBeVisible();
      if (ios) {
        await expect(page.getByRole("link", { name: "See plans" })).toHaveCount(0);
        await noPurchasePath(page);
      } else {
        await expect(page.getByRole("link", { name: "See plans" }).first()).toBeVisible();
      }
    });

    for (const planStatus of ["past_due", "canceled"] as const) {
      test(`The ${planStatus} banner`, async ({ page, context }) => {
        await installStubBackend(context, {
          overrides: { getBillingBannerStatus: { planStatus, role: "owner" } },
        });
        await page.goto("/settings/sms", { waitUntil: "domcontentloaded" });
        const fact = planStatus === "past_due" ? "Payment failed." : "Subscription canceled.";
        await expect(page.getByText(fact)).toBeVisible({ timeout: 45_000 });
        const button = planStatus === "past_due" ? "Update payment" : "Reactivate";
        if (ios) {
          await expect(page.getByRole("link", { name: button })).toHaveCount(0);
          await expect(
            page.getByText("HoundStack plan billing is managed outside the mobile app.").first(),
          ).toBeVisible();
          await noPurchasePath(page);
        } else {
          await expect(page.getByRole("link", { name: button })).toBeVisible();
        }
      });
    }

    test("The trial banner", async ({ page, context }) => {
      await installStubBackend(context, { overrides: TRIALING });
      await page.goto("/settings/sms", { waitUntil: "domcontentloaded" });
      await expect(page.getByText("9 days left in your free trial")).toBeVisible({
        timeout: 45_000,
      });
      // The body is folded under "What this means" on a phone.
      await page.getByRole("button", { name: "What this means" }).click();
      if (ios) {
        await expect(page.getByRole("link", { name: "Set up billing" })).toHaveCount(0);
        await expect(page.getByText(/When the trial ends the account is locked/)).toBeVisible();
        await noPurchasePath(page);
      } else {
        await expect(page.getByRole("link", { name: "Set up billing" })).toBeVisible();
        await expect(page.getByText(/If you don't choose a plan/)).toBeVisible();
      }
    });

    test("A locked account, as the owner", async ({ page, context }) => {
      await installStubBackend(context, { overrides: LOCKED });
      await page.goto("/settings/billing", { waitUntil: "domcontentloaded" });
      const lock = page.locator("[data-account-locked]");
      await expect(lock).toBeVisible({ timeout: 45_000 });
      await expect(lock).toContainText("Your free trial has ended");
      if (ios) {
        await expect(lock).toContainText("managed outside the mobile app");
        await expect(lock).not.toContainText(PURCHASE);
      } else {
        await expect(lock).toContainText("Choose a plan to unlock it.");
      }
    });

    test("A locked account, as anyone else", async ({ page, context }) => {
      await installStubBackend(context, { overrides: LOCKED_NON_OWNER });
      await page.goto("/settings/billing", { waitUntil: "domcontentloaded" });
      const notice = page.getByTestId("non-owner-locked-notice");
      await expect(notice).toBeVisible({ timeout: 45_000 });
      await expect(notice).toContainText(
        ios
          ? "This account's trial has ended. The owner manages the plan."
          : "This account's trial has ended. Ask the owner to subscribe.",
      );
    });

    test("The onboarding welcome", async ({ page, context }) => {
      await installStubBackend(context);
      await page.goto("/onboarding", { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading", { name: /Welcome to/ })).toBeVisible({
        timeout: 45_000,
      });
      if (ios) {
        await expect(page.getByRole("button", { name: "Pick a plan" })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Set up your business" })).toBeVisible();
        await noPurchasePath(page);
      } else {
        await expect(page.getByRole("button", { name: "Pick a plan" })).toBeVisible();
        await expect(page.getByText(/Choose a plan for your crew/)).toBeVisible();
      }
    });

    for (const planStatus of ["past_due", "canceled"] as const) {
      test(`The ${planStatus} banner, for anyone but the owner`, async ({ page, context }) => {
        await installStubBackend(context, {
          overrides: { getBillingBannerStatus: { planStatus, role: "office_manager" } },
        });
        await page.goto("/settings/sms", { waitUntil: "domcontentloaded" });
        const fact = planStatus === "past_due" ? "Payment failed." : "Subscription canceled.";
        await expect(page.getByText(fact)).toBeVisible({ timeout: 45_000 });
        if (ios) {
          await expect(
            page.getByText("Some actions may be blocked until the owner resolves it.").first(),
          ).toBeVisible();
          await noPurchasePath(page);
        } else {
          await expect(page.getByText(/Ask an owner to/).first()).toBeVisible();
        }
      });
    }

    test("Clients, with Managed texting not added", async ({ page, context }) => {
      await installStubBackend(context, { overrides: TEXTING_NOT_ADDED });
      await page.goto("/clients", { waitUntil: "domcontentloaded" });
      await expect(page.getByText(/have no texting consent on file/)).toBeVisible({
        timeout: 45_000,
      });
      if (ios) {
        await expect(page.getByRole("link", { name: "Set up texting" })).toHaveCount(0);
        await expect(page.getByText(/Managed texting is not on this plan\./).first()).toBeVisible();
        await noPurchasePath(page);
      } else {
        await expect(page.getByRole("link", { name: "Set up texting" })).toBeVisible();
      }
    });

    test("Messages, with Managed texting not added", async ({ page, context }) => {
      await installStubBackend(context, { overrides: TEXTING_NOT_ADDED });
      await page.goto("/messages", { waitUntil: "domcontentloaded" });
      const sentence = ios
        ? /Managed texting is not on this plan\./
        : /the Managed texting add-on on Plan & billing/;
      await expect(page.getByText(sentence).first()).toBeVisible({ timeout: 45_000 });
      if (ios) await noPurchasePath(page);
    });
  });
}
