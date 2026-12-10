/**
 * Office pages and staff cards when a REFETCH fails (#1411, #1412, in a real
 * browser).
 *
 * A screen that already has its data and then fails to fetch it again (a
 * return to the tab after a while, with the connection gone or the server
 * down) must keep what it shows. Before #1412 the office pages swapped their
 * list for "Couldn't load …"; before #1411 the client's saved cards did the
 * same, and a plan gate that had said "not on your plan" opened the feature.
 * Both fixes were tested by reading source only; this opens the pages.
 *
 * How a refetch is made, the same way as the public-pages spec (#1404):
 *   - the browser's Date is pinned (`page.clock.setFixedTime`) and moved
 *     forward past the data's freshness (30s for a return, 60s for the plan);
 *   - a `visibilitychange` on window is what React Query's focusManager
 *     listens for, so that is "coming back to the tab";
 *   - the read under test then answers 500 (StubRefusal) from then on.
 * Timers run on real time, so the app's own retries happen as they would:
 * three for the office lists and the plan (about 7s), none for the cards
 * (PaymentMethodsPanel sets `retry: false`). Each test waits until the
 * refetch and every retry has been asked before it looks.
 *
 * ── WHICH PARTS NEED WHICH PR ─────────────────────────────────────────────
 *
 * Each test's title names the PR it needs. On main 67d98181:
 *   [needs #1412]  /payments, /quotes, /campaigns -- FAIL on main.
 *   [needs #1411]  client Billing cards, the analytics plan gate -- FAIL on main.
 *   [main]         a read that never answered still shows its error card
 *                  (/quotes) and the plan gate still fails open -- PASS on
 *                  main, and must keep passing with both PRs.
 * Merge this after #1411 and #1412. The name puts it under the existing
 * `every-tab-on-the-client-page` filter of `npm run test:viewports:cases`,
 * so package.json is unchanged. Locally:
 *     npx playwright test every-tab-on-the-client-page-and-the-office-pages-when-a-refetch-fails
 */
import { test, expect, type Page } from "@playwright/test";
import { installSignedInSession } from "./fixtures/session";
import { installStubBackend, BASE_STUBS, StubRefusal, type Stub } from "./fixtures/stub-backend";
import { CLIENT_ID } from "./fixtures/dataset";
import { FIRST_PAINT_MS } from "./fixtures/first-paint";

const DOWN = "upstream request timed out";

/** A business whose Stripe account is live: the page's connected branch. */
const STRIPE_CONNECTED = {
  emailVerified: true,
  connected: true,
  accountId: "acct_1QxTest4417",
  status: "active",
  chargesEnabled: true,
  connectedAt: "2026-03-02T15:04:00.000Z",
};
/** One saved card, so the Billing tab has something to keep. */
const ONE_CARD = {
  hasCustomer: true,
  methods: [
    { id: "pm_4417", brand: "visa", last4: "4242", expMonth: 4, expYear: 2031, isDefault: true },
  ],
};
/** Launch has no advanced analytics: the gate shows its upgrade card. */
const ON_LAUNCH = { tier: "launch", entitlements: [] };
const NOT_ON_PLAN = "Advanced analytics isn't on your plan";
const COHORT_SHOWN = "% of each signup cohort with a completed visit N months later.";

function stubbed(name: string, args: Record<string, unknown>) {
  const stub = BASE_STUBS[name];
  return typeof stub === "function" ? (stub as (a: typeof args) => unknown)(args) : stub;
}

/** Answers `answer` until `fail()` says otherwise, then refuses, counting calls. */
function flaky(answer: (args: Record<string, unknown>) => unknown) {
  const s = { calls: 0, failing: false };
  const stub: Stub = (args: Record<string, unknown>) => {
    s.calls += 1;
    if (s.failing) throw new StubRefusal(DOWN);
    return answer(args);
  };
  return { s, stub };
}

async function openSignedIn(page: Page, path: string, overrides: Record<string, Stub>) {
  await installSignedInSession(page.context());
  await installStubBackend(page.context(), { role: "owner", overrides });
  await page.goto(path, { waitUntil: "domcontentloaded" });
}

/** Leave the tab for `ms` and come back: Date moves on, then the page is
 *  told it is visible again. */
async function comeBackAfter(page: Page, start: number, ms: number) {
  await page.clock.setFixedTime(start + ms);
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
}

/** Wait until `count()` reaches `n` (the failed refetch and its retries have
 *  all been asked), then give the page a moment to draw what follows. */
async function waitForCalls(page: Page, count: () => number, n: number, what: string) {
  await expect
    .poll(count, { message: `${what} was refetched`, timeout: 20_000 })
    .toBeGreaterThanOrEqual(n);
  await page.waitForTimeout(1_500);
}

async function showTab(page: Page, name: string) {
  const tab = page.getByRole("tab", { name, exact: true }).first();
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

for (const width of [390, 1280]) {
  test.describe(`${width}px`, () => {
    test.use({
      viewport: { width, height: 900 },
      hasTouch: width < 768,
      isMobile: width < 768,
      deviceScaleFactor: 2,
    });

    for (const c of [
      {
        label: "payments",
        path: "/payments",
        fn: "getStripeConnectStatus",
        answer: () => STRIPE_CONNECTED,
        shown: "acct_…4417",
        failed: "Couldn't check your Stripe account",
      },
      {
        label: "quotes",
        path: "/quotes",
        fn: "listQuotes",
        answer: (a: Record<string, unknown>) => stubbed("listQuotes", a),
        shown: "Spring cleanup",
        failed: "Couldn't load your quotes.",
      },
      {
        label: "campaigns",
        path: "/campaigns",
        fn: "listCampaigns",
        answer: (a: Record<string, unknown>) => stubbed("listCampaigns", a),
        shown: "We now serve Oak Park, Forest Park and River Forest",
        failed: "Couldn't load your campaigns.",
      },
    ]) {
      test(`[needs #1412] ${c.label}: a failed refetch keeps the page`, async ({ page }) => {
        const start = Date.now();
        await page.clock.setFixedTime(start);
        const { s, stub } = flaky(c.answer);
        await openSignedIn(page, c.path, { [c.fn]: stub });
        await expect(page.getByText(c.shown).first()).toBeVisible({ timeout: FIRST_PAINT_MS });

        s.failing = true;
        const before = s.calls;
        await comeBackAfter(page, start, 60_000);
        await waitForCalls(page, () => s.calls, before + 4, `the ${c.label} read`);

        await expect(page.getByText(c.failed)).toHaveCount(0);
        await expect(page.getByText(c.shown).first()).toBeVisible();
      });
    }

    test("[needs #1411] client Billing: a failed refetch keeps the saved cards", async ({
      page,
    }) => {
      const start = Date.now();
      await page.clock.setFixedTime(start);
      const { s, stub } = flaky(() => ONE_CARD);
      await openSignedIn(page, `/clients/${CLIENT_ID}`, { listClientPaymentMethods: stub });
      await showTab(page, "Billing");
      const card = page.getByText("····4242");
      await expect(card).toBeVisible({ timeout: FIRST_PAINT_MS });

      // No automatic retries here: one failed read is the whole refetch.
      s.failing = true;
      const before = s.calls;
      await comeBackAfter(page, start, 60_000);
      await waitForCalls(page, () => s.calls, before + 1, "the saved cards");

      await expect(page.getByText("Couldn't load payment methods.")).toHaveCount(0);
      await expect(card).toBeVisible();
    });

    test("[needs #1411] plan gate: a gated feature stays gated after a failed refetch", async ({
      page,
    }) => {
      const start = Date.now();
      await page.clock.setFixedTime(start);
      const { s, stub } = flaky(() => ON_LAUNCH);
      await openSignedIn(page, "/analytics", { getMyEntitlements: stub });
      await showTab(page, "Cohort retention");
      const gate = page.getByRole("heading", { name: NOT_ON_PLAN });
      await expect(gate).toBeVisible({ timeout: FIRST_PAINT_MS });

      // The plan is fresh for 60s; two minutes away, back with the server down.
      s.failing = true;
      const before = s.calls;
      await comeBackAfter(page, start, 2 * 60_000);
      await waitForCalls(page, () => s.calls, before + 4, "the plan");

      await expect(gate).toBeVisible();
      await expect(page.getByText(COHORT_SHOWN)).toHaveCount(0);
    });

    test("[main] a read that never answered: the error card shows and the plan gate fails open", async ({
      page,
    }) => {
      const refuse: Stub = () => {
        throw new StubRefusal(DOWN);
      };

      // /quotes with no answer at all: its error card, not an empty list.
      await openSignedIn(page, "/quotes", { listQuotes: refuse, getMyEntitlements: refuse });
      await expect(page.getByText("Couldn't load your quotes.")).toBeVisible({
        timeout: FIRST_PAINT_MS,
      });
      await expect(page.getByText("Spring cleanup")).toHaveCount(0);

      // The plan lookup never answered: the feature shows, as on main.
      await page.goto("/analytics", { waitUntil: "domcontentloaded" });
      await showTab(page, "Cohort retention");
      await expect(page.getByText(COHORT_SHOWN)).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole("heading", { name: NOT_ON_PLAN })).toHaveCount(0);
    });
  });
}
