// A failed save on Settings and on the Schedule, in a real browser.
//
// Named to sit under the existing `settings-survives-a-cold-load` entry of
// test:viewports:cases, so it runs in CI without a second edit to that list.
//
// Three merged fixes were measured only in happy-dom until this file:
//
//   #1355  Settings → Services → New add-on cleared its fields on the click,
//          before the server answered, so a failed save left an empty form.
//          The reset now waits for success, and the button is disabled while
//          the call is out.
//   #1359  A failed Settings save toasted e.message as it came back, so a
//          validator's issue list reached the owner as brackets and field
//          paths. It now says common.notSaved ("That didn't save. Try again in a minute.").
//   #1324  The same, on the Schedule: the visit drawer's saves.
//
// The backend is the stub (fixtures/stub-backend.ts). Each failure is the
// server function answering 500 with a validator's issue list as its text,
// which is what a refused input looks like in production (serverFnFetcher
// throws `new Error(await response.text())`).

import { test, expect, type Page, type Route } from "@playwright/test";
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
/** common.notSaved, the line both fixes fall back to: "That didn't save. Try again in a minute." */
const NOT_SAVED = en.common.notSaved;

const refuse = () => {
  throw new StubRefusal(VALIDATOR_JSON);
};

/** A stop on today's board, with a tech, so the drawer offers the pin. */
const TODAYS_STOP = fx
  .visitsBetween(fx.TODAY, fx.TODAY)
  .find((v: any) => v.status === "scheduled" && v.assigned_staff_id) as Record<string, any>;

const VISIT_DETAIL = {
  visit: {
    ...TODAYS_STOP,
    route_pinned: false,
    started_at: null,
    completed_at: null,
    skip_reason: null,
    skip_reason_code: null,
    client_package_id: null,
    visit_checklist: null,
    visit_photos: [],
    clients: {
      ...TODAYS_STOP.clients,
      primary_phone: "+13125550142",
      primary_email: null,
      credit_balance_cents: 0,
    },
    properties: {
      id: fx.PROPERTY_ID,
      street: "4417 North Wolcott Avenue",
      city: "Chicago",
      region: "IL",
      postal_code: "60640",
      latitude: 41.96,
      longitude: -87.67,
    },
    zones: { name: "North Shore and Lakeview" },
    subscriptions: { price_cents: 4000, frequency: "weekly" },
    services: { name: "Pet waste removal", service_line: "pet_waste", default_duration_min: null },
  },
  dogs: [],
  recent: [],
  upcoming: [],
};

/** The server function a `_serverFn` request is for, from its id. */
function serverFnName(url: string): string {
  const id = new URL(url).pathname.split("/_serverFn/")[1] ?? "";
  try {
    const meta = JSON.parse(Buffer.from(decodeURIComponent(id), "base64url").toString());
    return String(meta.export ?? "").replace(/_createServerFn_handler$/, "");
  } catch {
    return "";
  }
}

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
 * The toast the failure raised, read once it is up. Read rather than asserted
 * absent: a "not this text" check retries until it passes, and a toast that
 * showed the issue list and then timed out would pass it.
 */
async function failureToastText(page: Page): Promise<string> {
  const toast = page.locator("[data-sonner-toast]").first();
  await expect(toast, "a failed save says so").toBeVisible({ timeout: 15_000 });
  return toast.innerText();
}

for (const width of [390, 1280]) {
  test.describe(`a failed save at ${width}px`, () => {
    test.use({
      viewport: { width, height: width < 768 ? 844 : 900 },
      hasTouch: width < 1280,
      isMobile: width < 768,
    });

    test("New add-on keeps every typed field, and Save waits for the answer (#1355)", async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await installSignedInSession(page.context());
      await installStubBackend(page.context(), { role: "owner" });

      // Held until released, so the button can be read while the call is out.
      let release!: () => void;
      const answered = new Promise<void>((r) => (release = r));
      let sent = 0;
      await page.route("**/_serverFn/**", async (route: Route) => {
        if (serverFnName(route.request().url()) !== "upsertAddonService") return route.fallback();
        sent += 1;
        await answered;
        await route.fulfill({ status: 500, contentType: "text/plain", body: VALIDATOR_JSON });
      });

      await page.goto("/settings/services#add-ons", { waitUntil: "domcontentloaded" });
      const section = page.locator("section").filter({
        has: page.getByRole("heading", { name: "New add-on", exact: true }),
      });
      await expect(section).toBeVisible({ timeout: FIRST_PAINT_MS });
      await section.scrollIntoViewIfNeeded();
      await measure(page, width, `New add-on @${width}px`);

      const [code, name, price] = [0, 1, 2].map((i) => section.locator("input").nth(i));
      const [kind, frequency] = [0, 1].map((i) => section.locator("select").nth(i));
      await code.fill("GATE-KEY");
      await name.fill("Side gate key pickup");
      await price.fill("12.50");
      await kind.selectOption("recurring");
      await frequency.selectOption({ index: 1 });
      const chosenFrequency = await frequency.inputValue();
      expect(chosenFrequency).not.toBe("");

      const save = section.getByRole("button", { name: "Add add-on", exact: true });
      await save.click();
      await expect.poll(() => sent).toBe(1);
      await expect(save, "Save is disabled while the call is out").toBeDisabled();
      // A second tap while it is out sends nothing.
      await save.click({ force: true });

      release();
      await expect(save).toBeEnabled({ timeout: 15_000 });
      expect(sent).toBe(1);

      await expect(code).toHaveValue("GATE-KEY");
      await expect(name).toHaveValue("Side gate key pickup");
      await expect(price).toHaveValue("12.50");
      await expect(kind).toHaveValue("recurring");
      await expect(frequency).toHaveValue(chosenFrequency);
      await measure(page, width, `New add-on after a failed save @${width}px`);
    });

    // #1380: New add-on was the one Settings save #1359 left out; #1379 fixed it.
    test("New add-on's failed save says it was not saved, never the validator's text (#1380)", async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await installSignedInSession(page.context());
      await installStubBackend(page.context(), {
        role: "owner",
        overrides: { upsertAddonService: refuse },
      });
      await page.goto("/settings/services#add-ons", { waitUntil: "domcontentloaded" });
      const section = page.locator("section").filter({
        has: page.getByRole("heading", { name: "New add-on", exact: true }),
      });
      await expect(section).toBeVisible({ timeout: FIRST_PAINT_MS });
      await section.locator("input").nth(0).fill("GATE-KEY");
      await section.locator("input").nth(1).fill("Side gate key pickup");
      await section.getByRole("button", { name: "Add add-on", exact: true }).click();

      const said = await failureToastText(page);
      expect(said, `New add-on @${width}px`).not.toMatch(RAW);
      expect(said, `New add-on @${width}px`).toContain(NOT_SAVED);
    });

    test("a failed Settings save says it was not saved, never the validator's text (#1359)", async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await installSignedInSession(page.context());
      await installStubBackend(page.context(), {
        role: "owner",
        overrides: { setServiceActive: refuse },
      });

      await page.goto("/settings/services", { waitUntil: "domcontentloaded" });
      const deactivate = page.getByRole("button", { name: "Deactivate", exact: true }).first();
      await expect(deactivate).toBeVisible({ timeout: FIRST_PAINT_MS });
      await deactivate.click();

      const said = await failureToastText(page);
      expect(said, `Settings → Services @${width}px`).toContain(NOT_SAVED);
      expect(said, `Settings → Services @${width}px`).not.toMatch(RAW);
      await measure(page, width, `Settings → Services after a failed save @${width}px`);
    });

    test("a failed Schedule save says it was not saved, never the validator's text (#1324)", async ({
      page,
    }) => {
      test.setTimeout(180_000);
      await installSignedInSession(page.context());
      await installStubBackend(page.context(), {
        role: "owner",
        overrides: { getVisitDetail: VISIT_DETAIL, setVisitRoutePinned: refuse },
      });

      await page.goto("/routes", { waitUntil: "domcontentloaded" });
      const stop = page
        .getByText(String(TODAYS_STOP.clients.display_name), { exact: true })
        .locator("visible=true")
        .first();
      await expect(stop).toBeVisible({ timeout: FIRST_PAINT_MS });
      await stop.click();
      const drawer = page.getByRole("dialog").first();
      const pin = drawer.getByRole("switch");
      await expect(pin).toBeVisible({ timeout: 30_000 });
      await pin.click();

      const said = await failureToastText(page);
      expect(said, `Schedule visit drawer @${width}px`).toContain(NOT_SAVED);
      expect(said, `Schedule visit drawer @${width}px`).not.toMatch(RAW);
      await measure(page, width, `Schedule visit drawer after a failed save @${width}px`);
    });
  });
}
