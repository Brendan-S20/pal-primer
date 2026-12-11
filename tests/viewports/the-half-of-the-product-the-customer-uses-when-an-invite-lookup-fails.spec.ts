/**
 * An invite link whose lookup failed, or that is wrong (#1432, in a real
 * browser).
 *
 * A teammate opens their invitation on /invite/:token or on Get started
 * (/get-started?invite=<token>, JoinTeamPage). When the lookup never gets an
 * answer, that says nothing about the invite, so neither page may say it
 * doesn't exist. /invite/:token already shows "Couldn't check this invite";
 * before #1443, Get started said "We couldn't find it." Two answers must not
 * move with it:
 *   - a token the server says it doesn't know keeps its not-found text
 *     ("Invite not found." on /invite, "We couldn't find it." on Get started);
 *   - a malformed token (too short to exist, refused unread by the server's
 *     validator) keeps the same not-found text.
 *
 * The lookup is cut off with `route.abort` (no response at all). The stub
 * answers a too-short token the way the server does (a refusal), so on main
 * each page shows what a teammate would see.
 *
 * ── WHICH PARTS NEED WHICH PR ─────────────────────────────────────────────
 *
 * Each test's title names the PR it needs. On main cf39d92e:
 *   [needs #1443]  Get started: a cut-off lookup says "Couldn't check this
 *                  invite" -- FAIL on main (it says "We couldn't find it.").
 *   [main]         everything else -- PASS on main, and must keep passing.
 * Merge this after #1443. The name puts it in `npm run test:viewports:cases`
 * (the "the-half-of-the-product-the-customer-uses" filter), so package.json is
 * unchanged. Locally:
 *     npx playwright test the-half-of-the-product-the-customer-uses-when-an-invite-lookup-fails
 */
import { test, expect, type Page, type Route } from "@playwright/test";
import { installStubBackend, StubRefusal } from "./fixtures/stub-backend";

const UNKNOWN = "3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d";
const MALFORMED = "abc";
const COULD_NOT_CHECK = "Couldn't check this invite";

const PAGES = [
  {
    label: "/invite/:token",
    url: (t: string) => `/invite/${t}`,
    needs: "[main]",
    notFoundHeading: "Invitation",
    notFound: "Invite not found.",
  },
  {
    label: "Get started (Join your team)",
    url: (t: string) => `/get-started?invite=${t}`,
    needs: "[needs #1443]",
    notFoundHeading: "This invitation can't be used",
    notFound: "We couldn't find it.",
  },
] as const;

/** The server function a `/_serverFn/<id>` request calls, by export name. */
function serverFnName(route: Route): string {
  const id = new URL(route.request().url()).pathname.split("/_serverFn/")[1] ?? "";
  try {
    const meta = JSON.parse(Buffer.from(decodeURIComponent(id), "base64url").toString());
    return String(meta.export ?? "").replace(/_createServerFn_handler$/, "");
  } catch {
    return "";
  }
}

/** The stub backend, with lookupInviteByToken answering as the server does:
 *  a token shorter than 10 is refused unread, any other is not found. Returns
 *  how many times it was asked. */
async function backend(page: Page) {
  const calls = { count: 0 };
  await installStubBackend(page.context(), {
    overrides: {
      lookupInviteByToken: (args: Record<string, unknown>) => {
        calls.count += 1;
        if (String(args.token ?? "").length < 10) throw new StubRefusal("Invalid input");
        return { ok: false, reason: "not_found" };
      },
    },
  });
  return calls;
}

for (const width of [390, 1280]) {
  test.describe(`${width}px`, () => {
    test.use({
      viewport: { width, height: 900 },
      hasTouch: width < 768,
      isMobile: width < 768,
      deviceScaleFactor: 2,
    });

    for (const p of PAGES) {
      test(`${p.needs} ${p.label}: a lookup cut off at the network says it couldn't check`, async ({
        page,
      }) => {
        await backend(page);
        const aborted = { count: 0 };
        await page.route("**/_serverFn/**", async (route) => {
          if (serverFnName(route) === "lookupInviteByToken") {
            aborted.count += 1;
            return route.abort("internetdisconnected");
          }
          return route.fallback();
        });
        await page.goto(p.url(UNKNOWN), { waitUntil: "domcontentloaded" });

        await expect(page.getByText(COULD_NOT_CHECK, { exact: true })).toBeVisible({
          timeout: 30_000,
        });
        await expect(page.getByRole("alert").filter({ hasText: COULD_NOT_CHECK })).toContainText(
          "We couldn't reach HoundStack. Check your connection and reload this page to try again.",
        );
        expect(aborted.count).toBeGreaterThanOrEqual(1);
        await expect(page.getByText(p.notFound)).toHaveCount(0);
      });

      test(`[main] ${p.label}: a token the server doesn't know keeps its not-found text`, async ({
        page,
      }) => {
        const calls = await backend(page);
        await page.goto(p.url(UNKNOWN), { waitUntil: "domcontentloaded" });

        await expect(page.getByRole("heading", { level: 1, name: p.notFoundHeading })).toBeVisible({
          timeout: 30_000,
        });
        await expect(page.getByText(p.notFound)).toBeVisible();
        expect(calls.count).toBeGreaterThanOrEqual(1);
        await expect(page.getByText(COULD_NOT_CHECK)).toHaveCount(0);
      });

      test(`[main] ${p.label}: a malformed token keeps its not-found text`, async ({ page }) => {
        await backend(page);
        await page.goto(p.url(MALFORMED), { waitUntil: "domcontentloaded" });

        await expect(page.getByRole("heading", { level: 1, name: p.notFoundHeading })).toBeVisible({
          timeout: 30_000,
        });
        await expect(page.getByText(p.notFound)).toBeVisible();
        await expect(page.getByText(COULD_NOT_CHECK)).toHaveCount(0);
      });
    }
  });
}
