// A reassign over the dog cap and a door that did not save, in a real
// browser (#1458, #1459; the fix is #1463).
//
// Named to sit under the existing `a-failed-import-says-why` entry of
// test:viewports:cases, as a-failed-import-says-why-and-a-weather-move-says-
// not-saved.spec.ts does, so it runs in CI without a second edit to that list.
//
// The client's Visits tab drawer sent its reassign once, without the dog cap
// confirmation, and took the database's refusal ({ overCap }) as done: "Visit
// reassigned", nothing saved. With #1463 it shows the "Over the dog cap"
// warning every other assign control shows (#731). Cancel says "Not
// reassigned." and sends nothing more; "Assign anyway" sends the same write
// again with overCapAcknowledged.
//
// Neighbors walk mode took a door out of the queue when it was answered,
// before the server had saved it. A save that failed left the door gone for
// the rest of the walk. With #1463 it comes back.
//
// Cases tagged [needs #1463] fail on main before that fix. The rest pass on
// both and keep the ordinary path honest. The backend is the stub
// (fixtures/stub-backend.ts); every call to the two writes is recorded.

import { test, expect, type Page } from "@playwright/test";
import { installSignedInSession } from "./fixtures/session";
import { installStubBackend, StubRefusal, type Stub } from "./fixtures/stub-backend";
import { FIRST_PAINT_MS } from "./fixtures/first-paint";
import * as fx from "./fixtures/dataset";
import en from "../../src/lib/i18n/locales/en";

type Calls = Array<Record<string, unknown>>;

// ── The client's visit ───────────────────────────────────────────────────

const TOMORROW = fx.day(1);
const base = fx.visitsBetween(TOMORROW, TOMORROW)[0] as Record<string, unknown>;
const CLIENT = (fx.CLIENTS.find((c) => c.id === fx.CLIENT_ID) ?? fx.CLIENTS[0]) as {
  id: string;
  display_name: string;
  primary_phone?: string | null;
  primary_email?: string | null;
};
/** The walker the visit is moved to: a tech, not the one it has now. */
const WALKER = fx.STAFF.find((s) => s.role === "tech" && s.id !== fx.STAFF[0].id)!;

const VISIT = {
  ...base,
  id: "77777777-0000-4000-8000-000000001458",
  client_id: fx.CLIENT_ID,
  property_id: fx.PROPERTY_ID,
  scheduled_on: TOMORROW,
  status: "scheduled",
  assigned_staff_id: fx.STAFF[0].id,
  staff: { id: fx.STAFF[0].id, display_name: fx.STAFF[0].display_name },
  updated_at: "2026-12-01T12:00:00Z",
};

const VISIT_DETAIL = {
  visit: {
    ...VISIT,
    route_pinned: false,
    started_at: null,
    completed_at: null,
    skip_reason: null,
    skip_reason_code: null,
    client_package_id: null,
    visit_checklist: null,
    visit_photos: [],
    clients: {
      id: CLIENT.id,
      display_name: CLIENT.display_name,
      primary_phone: CLIENT.primary_phone ?? "+13125550142",
      primary_email: CLIENT.primary_email ?? null,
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
  },
};

/** What reassignVisit answers when the database refused the write for the
 *  walker's cap (walk_dog_cap_guard): nothing was saved. */
const OVER_CAP = {
  overCap: { dogs: 7, cap: 6, walker: WALKER.display_name, walkGroupId: null, staffId: WALKER.id },
};
const SAVED = { ok: true, clash: null, lessonClashes: [] };

/** Refused for the cap until the person confirms; saved once they do. */
const capUntilAcknowledged =
  (calls: Calls): Stub =>
  (args) => {
    calls.push(args);
    return args.overCapAcknowledged ? SAVED : OVER_CAP;
  };

async function openClientVisit(page: Page, reassign: Stub) {
  await installSignedInSession(page.context());
  await installStubBackend(page.context(), {
    role: "owner",
    overrides: {
      getVisitDetail: VISIT_DETAIL,
      listClientVisitHistory: { visits: [VISIT] },
      reassignVisit: reassign,
    },
  });
  await page.goto(`/clients/${fx.CLIENT_ID}?tab=visits`, { waitUntil: "domcontentloaded" });
  const tab = page.getByRole("tab", { name: "Visits", exact: true }).first();
  await expect(tab).toBeVisible({ timeout: FIRST_PAINT_MS });
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
  const open = page.getByRole("button", { name: /^View visit on / }).first();
  await expect(open).toBeVisible({ timeout: 30_000 });
  await open.click();
  const drawer = page.getByRole("dialog").first();
  await expect(drawer).toBeVisible();
  await drawer.getByRole("button", { name: "Reassign…" }).click();
  await drawer.locator("#va-staff").selectOption({ label: WALKER.display_name });
  await drawer.getByRole("button", { name: "Reassign visit" }).click();
}

const toastSaying = (page: Page, text: string) =>
  page.locator("[data-sonner-toast]").filter({ hasText: text });

// ── Neighbors ────────────────────────────────────────────────────────────

const door = (n: number) => ({
  id: `dddddddd-0000-4000-8000-0000000014${50 + n}`,
  seed_client_id: null,
  seed_client_name: null,
  address_line: `${1458 + n} North Wolcott Avenue, Chicago IL`,
  latitude: 41.96 + n * 0.001,
  longitude: -87.67,
  status: "new",
  notes: null,
  contacted_at: null,
  created_at: "2026-12-01T12:00:00.000Z",
});
const DOORS = [door(1), door(2)];
const LEADS = { rows: DOORS, summary: { total: 2, new: 2 } };

async function openWalkMode(page: Page, update: Stub) {
  await installSignedInSession(page.context());
  await installStubBackend(page.context(), {
    role: "owner",
    overrides: {
      listNeighborLeads: LEADS,
      listCanvassSeedClients: { clients: [], scope: "mine" },
      getCanvassSignupTarget: null,
      updateNeighborLead: update,
    },
  });
  await page.goto("/neighbors", { waitUntil: "domcontentloaded" });
  const walk = page.getByRole("button", { name: "Walk mode (2)" });
  await expect(walk).toBeVisible({ timeout: FIRST_PAINT_MS });
  await walk.click();
  await expect(page.getByText("Door 1 of 2", { exact: true })).toBeVisible();
  // The walk order is the page's to decide; the door on screen is the one
  // answered next.
  for (const d of DOORS) {
    if (await page.getByText(d.address_line, { exact: true }).isVisible()) return d.address_line;
  }
  throw new Error("walk mode shows neither door");
}

// ── Cases ────────────────────────────────────────────────────────────────

for (const width of [390, 1280]) {
  test.describe(`a reassign over the dog cap, or a door that did not save, at ${width}px`, () => {
    test.use({
      viewport: { width, height: width < 768 ? 844 : 900 },
      hasTouch: width < 1280,
      isMobile: width < 768,
    });

    test("[needs #1463] a reassign over the walker's dog cap asks first; Cancel says Not reassigned. and sends nothing more", async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const calls: Calls = [];
      await openClientVisit(page, capUntilAcknowledged(calls));

      const warning = page.getByRole("alertdialog").filter({ hasText: "Over the dog cap" });
      await expect(warning, "the existing dog cap warning").toBeVisible({ timeout: 15_000 });
      await expect(warning.getByTestId("dog-cap-warning")).toHaveText(
        "This walk will have 7 dogs; the cap is 6.",
      );
      await warning.getByRole("button", { name: "Cancel", exact: true }).click();

      await expect(toastSaying(page, "Not reassigned.")).toBeVisible({ timeout: 15_000 });
      await expect(toastSaying(page, "Visit reassigned")).toHaveCount(0);
      // The one refused attempt, and no confirmed write after it.
      expect(calls.map((c) => c.overCapAcknowledged ?? false)).toEqual([false]);
      expect(calls[0]).toMatchObject({ visitId: VISIT.id, staffId: WALKER.id });
    });

    test("[needs #1463] Assign anyway sends the same reassign again with overCapAcknowledged", async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const calls: Calls = [];
      await openClientVisit(page, capUntilAcknowledged(calls));

      const warning = page.getByRole("alertdialog").filter({ hasText: "Over the dog cap" });
      await expect(warning, "the existing dog cap warning").toBeVisible({ timeout: 15_000 });
      await warning.getByRole("button", { name: "Assign anyway", exact: true }).click();

      await expect(toastSaying(page, "Visit reassigned")).toBeVisible({ timeout: 15_000 });
      expect(calls).toHaveLength(2);
      expect(calls[0]).toMatchObject({ visitId: VISIT.id, staffId: WALKER.id });
      expect(calls[0].overCapAcknowledged ?? false).toBe(false);
      expect(calls[1]).toMatchObject({
        visitId: VISIT.id,
        staffId: WALKER.id,
        overCapAcknowledged: true,
      });
    });

    test("a reassign under the cap is saved once and says so, with no warning", async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const calls: Calls = [];
      await openClientVisit(page, (args) => {
        calls.push(args);
        return SAVED;
      });

      await expect(toastSaying(page, "Visit reassigned")).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ visitId: VISIT.id, staffId: WALKER.id });
    });

    test("[needs #1463] Neighbors walk mode: a door whose answer did not save goes back into the queue", async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const calls: Calls = [];
      const answered = await openWalkMode(page, (args) => {
        calls.push(args);
        throw new StubRefusal("");
      });
      await page.getByRole("button", { name: "Interested", exact: true }).click();

      // The failure is said, with the existing sentence.
      await expect(toastSaying(page, en.common.notSaved)).toBeVisible({ timeout: 15_000 });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ status: "interested" });
      // And the door is still in the walk: two doors, the unsaved one among them.
      await expect(page.getByText("Door 1 of 2", { exact: true })).toBeVisible();
      await expect(page.getByText(answered, { exact: true })).toBeVisible();
    });

    test("Neighbors walk mode: a door whose answer saved leaves the queue", async ({ page }) => {
      test.setTimeout(120_000);
      const calls: Calls = [];
      const answered = await openWalkMode(page, (args) => {
        calls.push(args);
        return { ok: true };
      });
      await page.getByRole("button", { name: "Interested", exact: true }).click();

      await expect(page.getByText("Door 1 of 1", { exact: true })).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByText(answered, { exact: true })).toHaveCount(0);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ status: "interested" });
    });
  });
}
