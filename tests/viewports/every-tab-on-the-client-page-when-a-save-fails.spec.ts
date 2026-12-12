// A failed save on the client page, in a real browser.
//
// Named to sit under the existing `every-tab-on-the-client-page` entry of
// test:viewports:cases, so it runs in CI without a second edit to that list.
//
// Two merged fixes were measured only in happy-dom until this file:
//
//   #1360  client-detail saves toasted e.message as it came back, so a
//          validator's issue list reached the owner as brackets and field
//          paths. Each now goes through readableError. Covered here:
//            - Billing: Add credit (BillingTab.tsx, AddCreditForm)
//            - Reviews & referrals: Apply a referral code (comms-panels.tsx)
//            - Summary: Add note (NotesPanel.tsx)
//   #1364  "Pause all services" that fails part-way, with no sentence of its
//          own, read "Some services may not have paused: . Check the Services
//          tab." It now leaves the ": ..." part out.
//
// Each save fails twice. First with a validator's issue list, which must read
// as common.notSaved ("That didn't save. Try again in a minute."); then with a refusal in
// words, which must read as written.
//
// The backend is the stub (fixtures/stub-backend.ts). A failure is the server
// function answering 500 with that text, which is what a refusal looks like
// in production (serverFnFetcher throws `new Error(await response.text())`).

import { test, expect, type Page } from "@playwright/test";
import { installSignedInSession } from "./fixtures/session";
import { installStubBackend, StubRefusal, BASE_STUBS } from "./fixtures/stub-backend";
import { CLIENT_ID } from "./fixtures/dataset";
import { FIRST_PAINT_MS } from "./fixtures/first-paint";
import en from "../../src/lib/i18n/locales/en";
import {
  measurePageOverflow,
  findControlsOffTheSide,
  findSilentlyClippedText,
  findControlsUnder44px,
} from "./rules";

/** A zod issue list, as a server function's validator throws it. */
const VALIDATOR_JSON = JSON.stringify([
  {
    code: "too_small",
    minimum: 1,
    type: "string",
    inclusive: true,
    exact: false,
    message: "String must contain at least 1 character(s)",
    path: ["clientId"],
  },
]);
/** What a person must never read: any part of that list. */
const RAW = /too_small|"path"|String must contain/;
/** common.notSaved: "That didn't save. Try again in a minute." */
const NOT_SAVED = en.common.notSaved;
/** A refusal the server wrote for a person. */
const WORDS = "Someone else changed this a moment ago. Refresh to see it.";
/** #1364, when the failure has no sentence of its own. */
const PAUSE_PARTIAL = "Some services may not have paused. Check the Services tab.";

/** Fails with the issue list the first time, and in words every time after. */
function refuseThenSay() {
  let calls = 0;
  return () => {
    calls += 1;
    throw new StubRefusal(calls === 1 ? VALIDATOR_JSON : WORDS);
  };
}

type Case = {
  /** Which merged fix, and where. */
  name: string;
  tab: string;
  /** The server function the save calls. */
  fn: string;
  /** Gets the tab to the point where `save` sends. */
  open: (page: Page) => Promise<void>;
  save: (page: Page) => Promise<void>;
};

const CASES: Case[] = [
  {
    name: "#1360 Billing: Add credit",
    tab: "Billing",
    fn: "addClientCredit",
    open: async (page) => {
      await page.getByRole("button", { name: "Add credit" }).click();
      await page.getByLabel("Amount ($)").fill("25");
      await page.getByLabel("Reason").fill("Missed visit goodwill");
    },
    save: (page) => page.getByRole("button", { name: "Add credit", exact: true }).click(),
  },
  {
    name: "#1360 Reviews & referrals: Apply a referral code",
    tab: "Reviews & referrals",
    fn: "applyReferralCode",
    open: async (page) => {
      await page.getByLabel("Referred by another client? Enter their code").fill("HOUND-4KQ2");
    },
    save: (page) => page.getByRole("button", { name: "Apply", exact: true }).click(),
  },
  {
    name: "#1360 Summary: Add note",
    tab: "Summary",
    fn: "createClientNote",
    open: async (page) => {
      await page.getByPlaceholder("Add an internal office note…").fill("Gate code is 4410.");
    },
    save: (page) => page.getByRole("button", { name: "Add note", exact: true }).click(),
  },
];

async function openClient(page: Page, overrides: Record<string, unknown>) {
  await installSignedInSession(page.context());
  await installStubBackend(page.context(), { role: "owner", overrides });
  await page.goto(`/clients/${CLIENT_ID}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("tab", { name: "Reviews & referrals" })).toBeVisible({
    timeout: FIRST_PAINT_MS,
  });
}

async function showTab(page: Page, name: string) {
  const tab = page.getByRole("tab", { name, exact: true }).first();
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

async function measure(page: Page, width: number, label: string) {
  // A confirm dialog on its way out is scaled to 0.95; measure after it left.
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  const { scrollW, innerW } = await measurePageOverflow(page);
  expect(scrollW, `${label}: the page scrolls sideways`).toBeLessThanOrEqual(innerW + 1);
  expect(await findControlsOffTheSide(page), `${label}: a control is off the side`).toEqual([]);
  expect(await findSilentlyClippedText(page), `${label}: text is cut off`).toEqual([]);
  if (width < 768) {
    expect(await findControlsUnder44px(page), `${label}: a control under 44px`).toEqual([]);
  }
}

const errorToasts = (page: Page) => page.locator('[data-sonner-toast][data-type="error"]');

for (const width of [390, 1280]) {
  test.describe(`a client page save that fails at ${width}px`, () => {
    test.use({
      viewport: { width, height: width < 768 ? 844 : 900 },
      hasTouch: width < 1280,
      isMobile: width < 768,
    });

    for (const c of CASES) {
      test(`${c.name} says it was not saved, and a refusal in words as written`, async ({
        page,
      }) => {
        test.setTimeout(120_000);
        await openClient(page, { [c.fn]: refuseThenSay() });
        await showTab(page, c.tab);
        await c.open(page);
        const label = `${c.name} @${width}px`;

        // The issue list. Read rather than asserted absent: a "not this text"
        // check retries until it passes, and a toast that showed the list and
        // then timed out would pass it.
        await c.save(page);
        const first = errorToasts(page).first();
        await expect(first, `${label}: a failed save says so`).toBeVisible({ timeout: 15_000 });
        const said = await first.innerText();
        expect(said, label).not.toMatch(RAW);
        expect(said, label).toContain(NOT_SAVED);
        await measure(page, width, label);

        // A refusal in words.
        await c.save(page);
        await expect(
          errorToasts(page).filter({ hasText: WORDS }),
          `${label}: a refusal in words reads as written`,
        ).toBeVisible({ timeout: 15_000 });
      });
    }

    test("#1364 a Pause all that stops part-way, with no sentence of its own", async ({ page }) => {
      test.setTimeout(120_000);
      // Two active services: the first pauses, the second fails with nothing
      // to say. That is the partial case the toast was written for.
      const base = BASE_STUBS.listSubscriptionsForClient as {
        subscriptions: Record<string, unknown>[];
      };
      const [sub] = base.subscriptions;
      const second = { ...sub, id: "ffffffff-0000-4000-8000-000000000002" };
      const paused: string[] = [];
      await openClient(page, {
        listSubscriptionsForClient: { subscriptions: [sub, second] },
        pauseSubscription: (args: Record<string, unknown>) => {
          paused.push(JSON.stringify(args));
          if (paused.length > 1) throw new StubRefusal("");
          return { ok: true };
        },
      });
      const label = `#1364 @${width}px`;

      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Pause services (2)" }).click();
      const dialog = page.getByRole("alertdialog", { name: "Pause all services?" });
      await dialog.getByRole("button", { name: "Pause services" }).click();

      const toast = errorToasts(page).first();
      await expect(toast, `${label}: the partial pause says so`).toBeVisible({ timeout: 15_000 });
      const said = (await toast.innerText()).trim();
      expect(paused, `${label}: both services were tried`).toHaveLength(2);
      expect(said, label).toBe(PAUSE_PARTIAL);
      expect(said, `${label}: no empty ": …" part`).not.toContain(":");
      expect(said, `${label}: no doubled period`).not.toContain("..");
      expect(said, `${label}: no generic fallback`).not.toContain(NOT_SAVED);
      await measure(page, width, label);
    });
  });
}
