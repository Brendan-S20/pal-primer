// A failed import step and a failed weather move, in a real browser (#1376).
//
// Named to sit under the existing `a-failed-import-says-why` entry of
// test:viewports:cases, so it runs in CI without a second edit to that list.
//
// #1376 changed two places that toasted e.message as it came back, so a
// validator's issue list reached the owner as brackets and field paths:
//
//   imports/$batchId  Commit, Try again, Undo and Cancel each keep their own
//                     fallback ("Commit failed", "The import did not finish",
//                     "Undo failed", "Cancel failed") through readableError.
//   WeatherStrip      Reschedule and the success toast's Undo say
//                     common.notSaved ("That didn't save. Try again in a minute.").
//
// The backend is the stub (fixtures/stub-backend.ts). Each failure is the
// server function answering 500 with a validator's issue list as its text,
// which is what a refused input looks like in production (serverFnFetcher
// throws `new Error(await response.text())`).

import { test, expect, type Page } from "@playwright/test";
import { installSignedInSession } from "./fixtures/session";
import { installStubBackend, StubRefusal } from "./fixtures/stub-backend";
import { FIRST_PAINT_MS } from "./fixtures/first-paint";
import * as fx from "./fixtures/dataset";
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
    code: "invalid_string",
    validation: "uuid",
    message: "Invalid uuid",
    path: ["batchId"],
  },
]);
/** What a person must never read: any part of that list. */
const RAW = /invalid_string|"path"|Invalid uuid/;
/** common.notSaved: "That didn't save. Try again in a minute." */
const NOT_SAVED = en.common.notSaved;

const refuse = () => {
  throw new StubRefusal(VALIDATOR_JSON);
};

// ── Imports ──────────────────────────────────────────────────────────────

const BATCH_ID = "7a11e000-0000-4000-8000-000000001376";
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

const ROWS = ["Ana Torres", "Ben Ode"].map((display_name, i) => ({
  id: `7a11e000-0000-4000-8000-00000000137${i}`,
  row_num: i + 1,
  raw: {},
  mapped: { display_name, account_type: "residential", primary_email: `client${i}@example.com` },
  action: "create",
  target_id: null,
  error: null,
}));

type BatchState = "previewing" | "failed" | "committed";

function batchDetail(state: BatchState) {
  const base = {
    id: BATCH_ID,
    source: "jobber",
    entity: "clients",
    filename: "Sample clients export.csv",
    created_at: minutesAgo(10),
    undone_at: null,
    superseded_by: null,
  };
  if (state === "previewing") {
    return {
      batch: {
        ...base,
        status: "previewing",
        commit_started_at: null,
        committed_at: null,
        error: null,
        stats: { total: 2, create: 2, update: 0, skip: 0, errors: 0 },
      },
      rows: ROWS,
      commitBlock: null,
      retryBlock: null,
    };
  }
  if (state === "failed") {
    const reason = "These account fields can only be changed by the platform.";
    return {
      batch: {
        ...base,
        status: "failed",
        commit_started_at: minutesAgo(5),
        committed_at: minutesAgo(4),
        error: reason,
        stats: { total: 2, create: 2, update: 0, skip: 0, errors: 0, created: 0, failed: 2 },
      },
      rows: ROWS.map((r) => ({ ...r, action: "error", error: reason })),
      commitBlock: { reason: "failed", committedBatchId: null, committedAt: null },
      retryBlock: null,
    };
  }
  return {
    batch: {
      ...base,
      status: "committed",
      commit_started_at: minutesAgo(5),
      committed_at: minutesAgo(4),
      error: null,
      stats: { total: 2, create: 2, update: 0, skip: 0, errors: 0, created: 2, updated: 0 },
    },
    rows: ROWS,
    commitBlock: { reason: "committed", committedBatchId: BATCH_ID, committedAt: minutesAgo(4) },
    retryBlock: null,
    undoBlock: null,
  };
}

type ImportCase = {
  step: string;
  state: BatchState;
  fn: string;
  button: RegExp;
  confirm?: string;
  fallback: string;
};

const IMPORT_CASES: ImportCase[] = [
  {
    step: "Commit",
    state: "previewing",
    fn: "commitImport",
    button: /^Commit import \(2 rows\)$/,
    fallback: "Commit failed",
  },
  {
    step: "Try again",
    state: "failed",
    fn: "retryImport",
    button: /^Try again$/,
    fallback: "The import did not finish",
  },
  {
    step: "Undo",
    state: "committed",
    fn: "undoImport",
    button: /^Undo this import$/,
    confirm: "Undo import",
    fallback: "Undo failed",
  },
  {
    step: "Cancel",
    state: "previewing",
    fn: "cancelImport",
    button: /^Cancel$/,
    confirm: "Cancel import",
    fallback: "Cancel failed",
  },
];

// ── Weather ──────────────────────────────────────────────────────────────

/** A stop on today's board, so the strip has a visit to flag and move. */
const TODAYS_STOP = fx
  .visitsBetween(fx.TODAY, fx.TODAY)
  .find((v: any) => v.status === "scheduled") as Record<string, any>;
const ZONE = { zone_id: "20ae0000-0000-4000-8000-000000001376", name: "North Shore and Lakeview" };
const TOMORROW = fx.day(1);

/** A wet day in a zone with a working forecast: what puts the icon on /routes. */
const WET_FORECAST = {
  enabled: true,
  zones: [
    {
      ...ZONE,
      status: "ok",
      days: [{ date: fx.TODAY, risky: true, reasons: ['0.31" rain', "80% chance"] }],
    },
  ],
};

const ANALYSIS = {
  day: fx.TODAY,
  total_visits: 1,
  flagged_count: 1,
  flagged_visit_ids: [TODAYS_STOP.id],
  zones: [
    {
      ...ZONE,
      risky: true,
      reasons: ['0.31" rain'],
      visit_count: 1,
      flagged_visit_ids: [TODAYS_STOP.id],
    },
  ],
};

const MOVED = {
  moved: 1,
  moves: [{ visitId: TODAYS_STOP.id, from: fx.TODAY, to: TOMORROW }],
  errors: [],
  notifyFailed: 0,
};

// ── Helpers ──────────────────────────────────────────────────────────────

async function measure(page: Page, width: number, label: string) {
  const { scrollW, innerW } = await measurePageOverflow(page);
  expect(scrollW, `${label}: the page scrolls sideways`).toBeLessThanOrEqual(innerW + 1);
  expect(await findControlsOffTheSide(page), `${label}: a control is off the side`).toEqual([]);
  expect(await findSilentlyClippedText(page), `${label}: text is cut off`).toEqual([]);
  if (width < 768) {
    expect(await findControlsUnder44px(page), `${label}: a control under 44px`).toEqual([]);
  }
}

/**
 * The error toast the failure raised, read once it is up. Read rather than
 * asserted absent: a "not this text" check retries until it passes, and a
 * toast that showed the issue list and then timed out would pass it.
 */
async function errorToastText(page: Page): Promise<string> {
  const toast = page.locator('[data-sonner-toast][data-type="error"]').first();
  await expect(toast, "a failed save says so").toBeVisible({ timeout: 15_000 });
  return toast.innerText();
}

async function openWeatherStrip(page: Page) {
  await page.goto("/routes", { waitUntil: "domcontentloaded" });
  const icon = page.getByRole("button", { name: "Show weather", exact: true });
  await expect(icon).toBeVisible({ timeout: FIRST_PAINT_MS });
  await icon.click();
  await page.getByRole("button", { name: "Check weather", exact: true }).click();
  const move = page.getByRole("button", { name: "Reschedule 1 →", exact: true });
  await expect(move).toBeEnabled({ timeout: 15_000 });
  return move;
}

for (const width of [390, 1280]) {
  test.describe(`a failed import step or weather move at ${width}px`, () => {
    test.use({
      viewport: { width, height: width < 768 ? 844 : 900 },
      hasTouch: width < 1280,
      isMobile: width < 768,
    });

    for (const c of IMPORT_CASES) {
      test(`import ${c.step} that fails says "${c.fallback}", never the validator's text`, async ({
        page,
      }) => {
        test.setTimeout(120_000);
        await installSignedInSession(page.context());
        await installStubBackend(page.context(), {
          role: "owner",
          overrides: { getImportBatch: batchDetail(c.state), [c.fn]: refuse },
        });
        await page.goto(`/imports/${BATCH_ID}`, { waitUntil: "domcontentloaded" });
        const button = page.getByRole("button", { name: c.button });
        await expect(button).toBeVisible({ timeout: FIRST_PAINT_MS });
        await button.click();
        if (c.confirm) {
          await page
            .getByRole("alertdialog")
            .getByRole("button", { name: c.confirm, exact: true })
            .click();
        }

        const said = await errorToastText(page);
        const label = `import ${c.step} @${width}px`;
        expect(said, label).not.toMatch(RAW);
        expect(said, label).toContain(c.fallback);
        // Measured once the confirm has finished closing: mid-exit its buttons
        // are scaled to 0.95 and read as 42px.
        await expect(page.getByRole("alertdialog")).toHaveCount(0);
        await measure(page, width, label);
      });
    }

    test("a weather reschedule that fails says it was not saved, never the validator's text", async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await installSignedInSession(page.context());
      await installStubBackend(page.context(), {
        role: "owner",
        overrides: {
          getWeatherForZones: WET_FORECAST,
          analyzeDayWeather: ANALYSIS,
          rescheduleVisits: refuse,
        },
      });
      const move = await openWeatherStrip(page);
      await move.click();

      const said = await errorToastText(page);
      const label = `weather reschedule @${width}px`;
      expect(said, label).not.toMatch(RAW);
      expect(said, label).toContain(NOT_SAVED);
      await measure(page, width, label);
    });

    test("a weather Undo that fails says it was not saved, never the validator's text", async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await installSignedInSession(page.context());
      await installStubBackend(page.context(), {
        role: "owner",
        overrides: {
          getWeatherForZones: WET_FORECAST,
          analyzeDayWeather: ANALYSIS,
          rescheduleVisits: MOVED,
          undoReschedule: refuse,
        },
      });
      const move = await openWeatherStrip(page);
      await move.click();
      const moved = page.locator("[data-sonner-toast]").filter({ hasText: /^Moved 1 visit/ });
      await expect(moved).toBeVisible({ timeout: 15_000 });
      await moved.getByRole("button", { name: "Undo", exact: true }).click();

      const said = await errorToastText(page);
      const label = `weather Undo @${width}px`;
      expect(said, label).not.toMatch(RAW);
      expect(said, label).toContain(NOT_SAVED);
      await measure(page, width, label);
    });
  });
}
