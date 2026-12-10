/**
 * A groomer's notes and add-on ticks, with no signal, in a real browser (#1313, #1337).
 *
 * #1337 put both on the offline queue, and its tests ran in happy-dom. This
 * runs the same path in Chromium, at 390 (touch) and 1280:
 *
 *   1. My Day opens online on a groom that is under way.
 *   2. The device goes offline. Groom notes are typed and saved: "Saved on
 *      this phone. It reaches the office when you have signal."
 *   3. An add-on is ticked: it reads "Queued" and stays ticked.
 *   4. The app is reopened offline: the notes are back in their boxes and the
 *      tick is still ticked.
 *   5. The groom is completed, still offline (queued behind the tick).
 *   6. Signal comes back: the stubbed server receives the notes and the tick,
 *      and the tick arrives before the queued Complete. A tick replayed after
 *      Complete would be refused by a finished groom.
 *
 * ── HOW THE RELOAD WORKS OFFLINE (same approach as #1368) ───────────────────
 *
 * `context.setOffline(true)` takes 127.0.0.1 down too, and the PWA worker
 * that would serve the app's files is refused in dev (src/pwa/register.ts).
 * So every file the dev server sent during the online load is kept and, while
 * offline, answered from memory; every server function fails as an offline
 * request does. Chromium also does not carry `navigator.onLine === false` into
 * a document loaded while offline, so an init script reports offline for as
 * long as this spec says the device is, as a phone opened in a dead zone does.
 *
 * Runs with `npm run test:viewports:cases`: the name is picked up by the
 * existing "what-the-tech-could-not-see" filter, so package.json is unchanged.
 * Locally:
 *     npx playwright test what-the-tech-could-not-see-offline-on-a-groom
 */
import { test, expect, type BrowserContext, type Page, type Route } from "@playwright/test";
import { installSignedInSession } from "./fixtures/session";
import { BASE_STUBS, installStubBackend } from "./fixtures/stub-backend";
import * as fx from "./fixtures/dataset";
import { FIRST_PAINT_MS } from "./fixtures/first-paint";
import {
  measurePageOverflow,
  findControlsOffTheSide,
  findSilentlyClippedText,
  findControlsUnder44px,
} from "./rules";

// ── The fixture: today's stop in progress, made a groom of one dog ──────────

const DOG_ID = "d0d0d0d0-0000-4000-8000-000000001337";
const DOG_NAME = "Biscuit";
const TEETH = "a0d0e000-0000-4000-8000-000000001337";
const NOTE = {
  blade: "7F body, 4 on the legs",
  style: "Teddy face, rounded feet",
  problems: "Matting behind both ears",
};

type Day = { visits: Array<Record<string, unknown> & { status?: string; properties?: object }> };

function groomDay(): { day: Day; visitId: string } {
  const day = structuredClone((BASE_STUBS.getMyDay as (a: object) => Day)({}));
  const visit = day.visits.find((v) => v.status === "in_progress");
  if (!visit) throw new Error("the stub day has no stop in progress to make a groom of");
  visit.services = {
    name: "Full groom",
    service_line: "mobile_grooming",
    default_duration_min: 90,
  };
  visit.groom_summary = "Full groom + Teeth brushing";
  visit.groom_dog_ids = [DOG_ID];
  visit.groom_pets = [];
  visit.properties = {
    ...visit.properties,
    dogs: [{ id: DOG_ID, name: DOG_NAME, breed: "Cavapoo" }],
  };
  return { day, visitId: visit.id as string };
}

function serverFnName(route: Route): string {
  const id = new URL(route.request().url()).pathname.split("/_serverFn/")[1] ?? "";
  try {
    const meta = JSON.parse(Buffer.from(decodeURIComponent(id), "base64url").toString());
    return String(meta.export ?? "").replace(/_createServerFn_handler$/, "");
  } catch {
    return "";
  }
}
const reply = (route: Route, result: unknown) =>
  route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ result }) });

// ── Playing the part of the service worker ──────────────────────────────────

type Kept = { status: number; headers: Record<string, string>; body: Buffer };
const OFFLINE_FLAG = "pw.device-offline";

/** Keep every file the dev server sends. Server functions are answers, not
 *  files, and are never kept. */
function keepTheShell(page: Page) {
  const kept = new Map<string, Kept>();
  const pending: Promise<void>[] = [];
  page.on("response", (res) => {
    const url = new URL(res.url());
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") return;
    if (url.pathname.startsWith("/_serverFn/") || res.status() >= 300) return;
    pending.push(
      res
        .body()
        .then((body) => {
          // Only the type is replayed: the body arrives decoded, so the wire
          // headers no longer describe it, and a multi-valued one comes back
          // joined with a newline, which Chromium refuses and aborts the load.
          const type = res.headers()["content-type"];
          kept.set(res.url(), {
            status: res.status(),
            headers: type ? { "content-type": type } : {},
            body,
          });
        })
        .catch(() => {
          /* a response the page threw away before it was read */
        }),
    );
  });
  return { kept, settled: async () => void (await Promise.all(pending)) };
}

/** Reports `navigator.onLine` from a flag in storage, so a document loaded
 *  while "offline" starts offline. Without the flag it is the browser's own. */
async function installOnLineFlag(context: BrowserContext) {
  await context.addInitScript((flag: string) => {
    const real = Object.getOwnPropertyDescriptor(Navigator.prototype, "onLine");
    Object.defineProperty(Navigator.prototype, "onLine", {
      configurable: true,
      get() {
        if (localStorage.getItem(flag) === "1") return false;
        return real?.get ? real.get.call(this) : true;
      },
    });
  }, OFFLINE_FLAG);
}

function offlineNetwork(kept: Map<string, Kept>) {
  return (route: Route) => {
    const hit = kept.get(route.request().url());
    if (hit) return route.fulfill({ status: hit.status, headers: hit.headers, body: hit.body });
    return route.abort("internetdisconnected");
  };
}

async function goOffline(page: Page, context: BrowserContext, kept: Map<string, Kept>) {
  const handler = offlineNetwork(kept);
  await page.evaluate((flag) => localStorage.setItem(flag, "1"), OFFLINE_FLAG);
  // Registered last, so it answers before the stubs do.
  await context.route("**/*", handler);
  await context.setOffline(true);
  return async function goOnline() {
    await page.evaluate((flag) => localStorage.removeItem(flag), OFFLINE_FLAG);
    await context.unroute("**/*", handler);
    // Fires `online`, which is what starts the replay.
    await context.setOffline(false);
  };
}

async function expectSound(page: Page, label: string) {
  const width = page.viewportSize()!.width;
  const { scrollW, innerW } = await measurePageOverflow(page);
  expect(scrollW, `${label}: the page scrolls sideways`).toBeLessThanOrEqual(innerW + 1);
  expect(await findControlsOffTheSide(page), `${label}: a control is off the side`).toEqual([]);
  expect(await findSilentlyClippedText(page), `${label}: text is cut off`).toEqual([]);
  if (width < 768) {
    expect(await findControlsUnder44px(page), `${label}: a control under 44px`).toEqual([]);
  }
}

// ── The spec ────────────────────────────────────────────────────────────────

for (const width of [390, 1280]) {
  test.describe(`${width}px`, () => {
    test.use({
      viewport: { width, height: 900 },
      hasTouch: width < 768,
      isMobile: width < 768,
    });

    test("notes and a tick saved with no signal survive a reopen and reach the office in order", async ({
      page,
      context,
    }) => {
      await installSignedInSession(context);
      await installOnLineFlag(context);
      // An org with no completion photo or checklist rule, so Complete is one
      // tap: what this is about is the order of the replay, not those rules.
      await installStubBackend(context, {
        role: "tech",
        overrides: {
          getMyOrg: {
            organization: {
              ...fx.ORGANIZATION,
              require_completion_photo: false,
              visit_checklist: [],
            },
          },
        },
      });
      const { day, visitId } = groomDay();

      // What reached the server, in order. Only the three calls this is about.
      const received: Array<{ name: string; body: string }> = [];
      let teethDone = false;
      await context.route("**/_serverFn/**", async (route) => {
        const name = serverFnName(route);
        if (name === "getMyDay") return reply(route, day);
        if (name === "getGroomVisitExtras") {
          return reply(route, {
            visitId,
            canMark: true,
            addons: [
              { addonServiceId: TEETH, name: "Teeth brushing", quantity: 1, done: teethDone },
            ],
            van: { power: true, water: false },
          });
        }
        if (name === "savePetGroomNote") {
          received.push({ name, body: route.request().postData() ?? "" });
          return reply(route, { ok: true });
        }
        if (name === "setGroomAddonDone") {
          received.push({ name, body: route.request().postData() ?? "" });
          teethDone = (route.request().postData() ?? "").includes("true");
          return reply(route, { notDone: teethDone ? [] : [TEETH] });
        }
        if (name === "completeVisit") {
          received.push({ name, body: route.request().postData() ?? "" });
        }
        return route.fallback();
      });
      const shell = keepTheShell(page);

      // 1. Online: the groom is open, with its notes and its add-on.
      await page.goto("/my-day", { waitUntil: "domcontentloaded" });
      const teeth = page.getByRole("checkbox", { name: /Teeth brushing/ });
      await expect(teeth).toBeVisible({ timeout: FIRST_PAINT_MS });
      await expect(teeth).not.toBeChecked();
      const blade = page.getByLabel("Blade");
      await expect(blade).toBeVisible();
      await shell.settled();

      // 2. Offline: the notes are saved on this phone.
      const goOnline = await goOffline(page, context, shell.kept);
      await blade.fill(NOTE.blade);
      await page.getByLabel("Style").fill(NOTE.style);
      await page.getByLabel("Problems").fill(NOTE.problems);
      await page.getByRole("button", { name: "Save notes" }).click();
      await expect(
        page.getByText("Saved on this phone. It reaches the office when you have signal.").first(),
      ).toBeVisible();

      // 3. The tick is queued and stays ticked.
      await teeth.click();
      await expect(teeth).toBeChecked();
      await expect(page.getByText(/Done · Queued/).first()).toBeVisible();

      // 4. Reopened, still offline.
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(page.getByLabel("Blade")).toHaveValue(NOTE.blade, { timeout: FIRST_PAINT_MS });
      await expect(page.getByLabel("Style")).toHaveValue(NOTE.style);
      await expect(page.getByLabel("Problems")).toHaveValue(NOTE.problems);
      await expect(teeth).toBeChecked();
      await expect(page.getByText(/Done · Queued/).first()).toBeVisible();
      await expectSound(page, `${width} reopened offline`);
      expect(received, "nothing may reach the server while offline").toEqual([]);

      // 5. Complete, still offline: queued behind the tick. Done after the
      // reopen because a finished groom's card no longer offers the notes.
      await page.getByRole("button", { name: "Complete", exact: true }).first().click();
      await expect(page.getByText(/done · syncing/).first()).toBeVisible();
      expect(received, "nothing may reach the server while offline").toEqual([]);

      // 6. Signal: the queue replays, the tick ahead of Complete.
      await goOnline();
      await expect
        .poll(() => received.map((r) => r.name), { timeout: 30_000 })
        .toEqual(
          expect.arrayContaining(["savePetGroomNote", "setGroomAddonDone", "completeVisit"]),
        );
      const names = received.map((r) => r.name);
      expect(names.indexOf("setGroomAddonDone")).toBeLessThan(names.indexOf("completeVisit"));
      const note = received.find((r) => r.name === "savePetGroomNote")!.body;
      for (const v of Object.values(NOTE)) expect(note).toContain(v);
      expect(note).toContain(DOG_ID);
      const tick = received.find((r) => r.name === "setGroomAddonDone")!.body;
      expect(tick).toContain(TEETH);
      // The body is seroval: `done` is its constant node, and true is {"t":2,"s":2}.
      expect(tick).toContain('"done"]');
      expect(tick).toMatch(/\{"t":2,"s":2\}\]\}/);
    });
  });
}
