// A failed save on office, shared and money pages, in a real browser.
//
// Named to sit under the existing `settings-survives-a-cold-load` entry of
// test:viewports:cases, so it runs in CI without a second edit to that list.
//
// Three merged fixes were measured only in happy-dom until this file. Each
// toasted e.message as it came back, so a validator's issue list reached the
// owner as brackets and field paths; each now goes through readableError:
//
//   #1365  office pages: Requests (a concern's status) and Inventory (Add item)
//   #1366  shared components: the calendar feed card (Create link)
//   #1356  money pages: a lead's status on Leads, and the Clients list's bulk
//          "Add tag" (1280 only: below sm the client list is cards, with no
//          selection, so a phone has no bulk tag to fail)
//
// Each save fails twice. First with a validator's issue list, which must read
// as common.notSaved ("That didn't save. Try again in a minute."); then with a refusal in
// words, which must read as written: readableError keeps a sentence the server
// meant for a person.
//
// The backend is the stub (fixtures/stub-backend.ts). A failure is the server
// function answering 500 with that text, which is what a refusal looks like
// in production (serverFnFetcher throws `new Error(await response.text())`).

import { test, expect, type Page } from "@playwright/test";
import { installSignedInSession } from "./fixtures/session";
import { installStubBackend, StubRefusal } from "./fixtures/stub-backend";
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
    path: ["id"],
  },
]);
/** What a person must never read: any part of that list. */
const RAW = /too_small|"path"|String must contain/;
/** common.notSaved: "That didn't save. Try again in a minute." */
const NOT_SAVED = en.common.notSaved;
/** A refusal the server wrote for a person. */
const WORDS = "Someone else changed this a moment ago. Refresh to see it.";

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
  path: string;
  /** The server function the save calls. */
  fn: string;
  overrides?: Record<string, unknown>;
  /** Narrower than this, the control is not offered at all. */
  minWidth?: number;
  /** Gets the page to the point where `save` sends. */
  open: (page: Page) => Promise<void>;
  save: (page: Page) => Promise<void>;
};

const CASES: Case[] = [
  {
    name: "#1365 Requests: a concern's status",
    path: "/concerns",
    fn: "updateConcernStatus",
    open: async (page) => {
      await expect(page.getByRole("button", { name: "Mark resolved" }).first()).toBeVisible({
        timeout: FIRST_PAINT_MS,
      });
    },
    save: (page) => page.getByRole("button", { name: "Mark resolved" }).first().click(),
  },
  {
    name: "#1365 Inventory: Add item",
    path: "/inventory",
    fn: "upsertItem",
    overrides: { listItems: [], listAssignments: [], listRecentMovements: [] },
    open: async (page) => {
      const add = page.getByRole("button", { name: "Add item" });
      await expect(add).toBeVisible({ timeout: FIRST_PAINT_MS });
      await add.click();
      const dialog = page.getByRole("dialog", { name: "New inventory item" });
      await dialog.getByRole("textbox").first().fill("Biodegradable bags, 500 roll");
    },
    save: (page) =>
      page
        .getByRole("dialog", { name: "New inventory item" })
        .getByRole("button", { name: "Save", exact: true })
        .click(),
  },
  {
    name: "#1366 Calendar feed card: Create link",
    path: "/settings/scheduling",
    fn: "createCalendarFeedLink",
    open: async (page) => {
      await expect(page.getByRole("button", { name: "Create link" })).toBeVisible({
        timeout: FIRST_PAINT_MS,
      });
    },
    save: (page) => page.getByRole("button", { name: "Create link" }).click(),
  },
  {
    name: "#1356 Leads: a lead's status",
    path: "/leads",
    fn: "updateLeadStatus",
    open: async (page) => {
      await expect(page.getByRole("combobox", { name: /^Status of / }).first()).toBeVisible({
        timeout: FIRST_PAINT_MS,
      });
    },
    // Any status but the one it has: the same one would not send.
    save: async (page) => {
      await page
        .getByRole("combobox", { name: /^Status of / })
        .first()
        .click();
      await page.getByRole("option", { selected: false }).first().click();
    },
  },
  {
    name: "#1356 Clients: Add tag",
    minWidth: 640,
    path: "/clients",
    fn: "bulkTagClients",
    open: async (page) => {
      const row = page
        .getByRole("checkbox", { name: /^Select (?!all)/ })
        .filter({ visible: true })
        .first();
      await expect(row).toBeVisible({ timeout: FIRST_PAINT_MS });
      await row.click();
      await page.getByRole("button", { name: "Add tag" }).click();
      await page.getByRole("dialog").getByLabel("Tag to add").fill("Tuesday");
    },
    save: (page) =>
      page.getByRole("dialog").getByRole("button", { name: "Add tag", exact: true }).click(),
  },
];

async function measure(page: Page, width: number, label: string) {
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
  test.describe(`an office or money save that fails at ${width}px`, () => {
    test.use({
      viewport: { width, height: width < 768 ? 844 : 900 },
      hasTouch: width < 1280,
      isMobile: width < 768,
    });

    for (const c of CASES) {
      test(`${c.name} says it was not saved, and a refusal in words as written`, async ({
        page,
      }) => {
        test.skip(width < (c.minWidth ?? 0), "not offered at this width");
        test.setTimeout(120_000);
        await installSignedInSession(page.context());
        await installStubBackend(page.context(), {
          role: "owner",
          overrides: { ...c.overrides, [c.fn]: refuseThenSay() },
        });
        await page.goto(c.path, { waitUntil: "domcontentloaded" });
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
  });
}
