/**
 * A visit the office closed while the tech was on it, in a real browser
 * (#1465; the fix is #1471).
 *
 * The server's Start / Complete / Skip return quietly when no row matches, so a
 * visit the office had already canceled read as done. #1471 makes the server
 * answer "visit_already_resolved" in that case. This spec plays that server
 * answer from the stub backend and checks what the screen and the offline queue
 * do with it, at 390 (touch) and 1280:
 *
 *   1. Online: Complete on a stop the office canceled shows the existing
 *      "That visit was already resolved", never a "Completed" toast.
 *   2. Offline: a Complete on that stop and a Start on the next one are
 *      queued. When signal comes back the refused Complete is not counted:
 *      "Synced 1 queued action", the already-resolved sentence, no "stalled",
 *      and the refused Complete is not sent again on the next replay.
 *
 * The server's own re-read is covered by #1471's vitest
 * (tests/a-visit-the-office-closed-is-not-reported-done.test.ts); here the
 * server is the stub (fixtures/stub-backend.ts).
 *
 * Cases tagged [needs #1471] fail on main before that fix. The rest pass on
 * both and keep the ordinary path honest.
 *
 * Runs with `npm run test:viewports:cases`: the name is picked up by the
 * existing "what-the-tech-could-not-see" filter, so package.json is unchanged.
 * The offline reload helpers follow what-the-tech-could-not-see-offline-on-a-groom.
 */
import { test, expect, type BrowserContext, type Page, type Route } from "@playwright/test";
import { installSignedInSession } from "./fixtures/session";
import { installStubBackend, StubRefusal } from "./fixtures/stub-backend";
import * as fx from "./fixtures/dataset";
import { FIRST_PAINT_MS } from "./fixtures/first-paint";
import en from "../../src/lib/i18n/locales/en";

const ALREADY_RESOLVED = en.closeOut.alreadyResolved;
const COMPLETED_TOASTS = [
  en.visit.completedWithNotices.split("{{")[0],
  en.visit.completedNoNotices,
  en.visit.completedNoticePending,
];
/** What #1471's server throws for an action the office's close got ahead of. */
const REFUSED = "visit_already_resolved";

type Args = Record<string, unknown>;
const visitIdOf = (a: Args) => String((a as { visitId?: unknown }).visitId ?? "");

/** An org whose Complete is one tap: no photo, no checklist. */
const ONE_TAP_ORG = {
  getMyOrg: {
    organization: { ...fx.ORGANIZATION, require_completion_photo: false, visit_checklist: [] },
  },
};

// ── Offline, as in what-the-tech-could-not-see-offline-on-a-groom ───────────

type Kept = { status: number; headers: Record<string, string>; body: Buffer };
const OFFLINE_FLAG = "pw.device-offline";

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

async function goOffline(page: Page, context: BrowserContext, kept: Map<string, Kept>) {
  const handler = (route: Route) => {
    const hit = kept.get(route.request().url());
    if (hit) return route.fulfill({ status: hit.status, headers: hit.headers, body: hit.body });
    return route.abort("internetdisconnected");
  };
  await page.evaluate((flag) => localStorage.setItem(flag, "1"), OFFLINE_FLAG);
  await context.route("**/*", handler);
  await context.setOffline(true);
  return async function goOnline() {
    await page.evaluate((flag) => localStorage.removeItem(flag), OFFLINE_FLAG);
    await context.unroute("**/*", handler);
    await context.setOffline(false);
  };
}

async function expectNoCompletedToast(page: Page) {
  for (const text of COMPLETED_TOASTS) {
    await expect(page.getByText(text, { exact: false })).toHaveCount(0);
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

    test("[needs #1471] Complete on a stop the office canceled says it was already resolved, not done", async ({
      page,
      context,
    }) => {
      await installSignedInSession(context);
      const completes: Args[] = [];
      await installStubBackend(context, {
        role: "tech",
        overrides: {
          ...ONE_TAP_ORG,
          completeVisit: (a: Args) => {
            completes.push(a);
            throw new StubRefusal(REFUSED);
          },
        },
      });

      await page.goto("/my-day", { waitUntil: "domcontentloaded" });
      const complete = page.getByRole("button", { name: "Complete", exact: true }).first();
      await expect(complete).toBeVisible({ timeout: FIRST_PAINT_MS });
      await complete.click();

      await expect(page.getByText(ALREADY_RESOLVED).first()).toBeVisible();
      expect(completes).toHaveLength(1);
      await expectNoCompletedToast(page);
      // Not the raw code, and not the generic "not saved".
      await expect(page.getByText(REFUSED)).toHaveCount(0);
      await expect(page.getByText(en.common.notSaved, { exact: true })).toHaveCount(0);
    });

    test("an ordinary Complete still says Completed", async ({ page, context }) => {
      await installSignedInSession(context);
      await installStubBackend(context, { role: "tech", overrides: ONE_TAP_ORG });

      await page.goto("/my-day", { waitUntil: "domcontentloaded" });
      const complete = page.getByRole("button", { name: "Complete", exact: true }).first();
      await expect(complete).toBeVisible({ timeout: FIRST_PAINT_MS });
      await complete.click();

      await expect(page.getByText(/^Completed\./).first()).toBeVisible();
      await expect(page.getByText(ALREADY_RESOLVED)).toHaveCount(0);
    });

    test("[needs #1471] a queued Complete the office got ahead of is not counted in Synced, and not sent again", async ({
      page,
      context,
    }) => {
      await installSignedInSession(context);
      await installOnLineFlag(context);
      const sent: Array<{ name: string; visitId: string }> = [];
      await installStubBackend(context, {
        role: "tech",
        overrides: {
          ...ONE_TAP_ORG,
          completeVisit: (a: Args) => {
            sent.push({ name: "completeVisit", visitId: visitIdOf(a) });
            throw new StubRefusal(REFUSED);
          },
          startVisit: (a: Args) => {
            sent.push({ name: "startVisit", visitId: visitIdOf(a) });
            return { ok: true };
          },
        },
      });
      const shell = keepTheShell(page);

      // Online: the day is open, a stop in progress and one not started.
      await page.goto("/my-day", { waitUntil: "domcontentloaded" });
      const complete = page.getByRole("button", { name: "Complete", exact: true }).first();
      await expect(complete).toBeVisible({ timeout: FIRST_PAINT_MS });
      const start = page.getByRole("button", { name: en.myDay.start, exact: true }).first();
      await expect(start).toBeVisible();
      await shell.settled();

      // Offline: Complete the stop in progress, then Start the next. Both queue.
      const goOnline = await goOffline(page, context, shell.kept);
      await complete.click();
      await expect(page.getByText(/done · syncing/).first()).toBeVisible();
      await start.click();
      await expect(page.getByText(/in progress · syncing/).first()).toBeVisible();
      expect(sent, "nothing may reach the server while offline").toEqual([]);

      // Signal: the replay runs. The office canceled the first stop meanwhile.
      await goOnline();
      await expect
        .poll(() => sent.map((s) => s.name), { timeout: 30_000 })
        .toEqual(["completeVisit", "startVisit"]);
      await expect(page.getByText(en.sync.synced_one.replace("{{count}}", "1"))).toBeVisible();
      await expect(page.getByText(ALREADY_RESOLVED).first()).toBeVisible();
      await expect(page.getByText(en.sync.stalled)).toHaveCount(0);
      await expect(page.getByText(/Synced [2-9]/)).toHaveCount(0);

      // A second replay (the next time the device comes online) has nothing
      // left: the refused Complete was given up, not kept to retry.
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await page.waitForTimeout(1500);
      expect(sent.filter((s) => s.name === "completeVisit")).toHaveLength(1);
    });
  });
}
