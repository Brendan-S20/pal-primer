/**
 * The My Day collect sheet, in a real browser: a double tap records once, and
 * every submit from one open sheet carries one client key (#1421).
 *
 * The key cases are marked [needs #1421]: on a main without that change the
 * key is made again on every submit, so they are expected to fail there.
 */
import { test, expect, type Page } from "@playwright/test";
import { installSignedInSession } from "./fixtures/session";
import { installStubBackend } from "./fixtures/stub-backend";
import { FIRST_PAINT_MS } from "./fixtures/first-paint";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The client key inside a server-function request body (seroval JSON). */
function clientKeyOf(body: string | null): string | null {
  const walk = (n: any): string | null => {
    if (!n || typeof n !== "object") return null;
    const keys: string[] | undefined = n.p?.k;
    if (Array.isArray(keys)) {
      const i = keys.indexOf("clientKey");
      if (i >= 0 && typeof n.p.v?.[i]?.s === "string") return n.p.v[i].s;
    }
    for (const v of Object.values(n)) {
      const found = walk(v);
      if (found) return found;
    }
    return null;
  };
  try {
    return walk(JSON.parse(body ?? "{}"));
  } catch {
    return null;
  }
}

/** Watches the collection request. `failFirst` answers the first with a server refusal. */
async function watchCollections(page: Page, failFirst: boolean) {
  const keys: (string | null)[] = [];
  await page.route("**/_serverFn/**", async (route) => {
    const id = new URL(route.request().url()).pathname.split("/_serverFn/")[1] ?? "";
    let name = "";
    try {
      name = String(
        JSON.parse(Buffer.from(decodeURIComponent(id), "base64url").toString()).export ?? "",
      );
    } catch {
      /* not ours */
    }
    if (!name.startsWith("recordFieldCollection")) return route.fallback();
    keys.push(clientKeyOf(route.request().postData()));
    if (failFirst && keys.length === 1) {
      return route.fulfill({ status: 500, contentType: "text/plain", body: "Try again" });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ result: "c0ffee00-0000-4000-8000-000000000001" }),
    });
  });
  return keys;
}

async function openTheSheet(page: Page, failFirst: boolean) {
  await page.setViewportSize({ width: 390, height: 900 });
  await installSignedInSession(page);
  await installStubBackend(page, { role: "tech" });
  // After the stub: the route added last is asked first.
  const keys = await watchCollections(page, failFirst);
  await page.goto("/my-day");
  await expect(page.getByRole("heading", { name: "My day", exact: true })).toBeVisible({
    timeout: FIRST_PAINT_MS,
  });
  await expect(page.getByText("Anastasia Vandermolen-Whitaker").first()).toBeVisible();
  await page.getByRole("button", { name: "Expand", exact: true }).first().click();
  await page.getByRole("button", { name: "Show all 9" }).click();
  await page.getByRole("button", { name: "Collected cash/check" }).click();
  return keys;
}

const save = (page: Page) => page.getByRole("button", { name: "Save", exact: true });

test("a double tap on Save sends one request", async ({ page }) => {
  const keys = await openTheSheet(page, false);
  await save(page).dblclick();
  await expect(page.getByText("Recorded. The office will confirm it.")).toBeVisible();
  expect(keys).toHaveLength(1);
  expect(keys[0]).toMatch(UUID);
});

test("[needs #1421] a retry from the same sheet carries the same key", async ({ page }) => {
  const keys = await openTheSheet(page, true);
  await save(page).click();
  await expect.poll(() => keys.length).toBe(1);
  await expect(save(page)).toBeEnabled();
  await save(page).click();
  await expect.poll(() => keys.length).toBe(2);
  expect(keys[0]).toMatch(UUID);
  expect(keys[1]).toBe(keys[0]);
});

test("closing the sheet and opening it again makes a new key", async ({ page }) => {
  const keys = await openTheSheet(page, true);
  await save(page).click();
  await expect.poll(() => keys.length).toBe(1);
  await expect(save(page)).toBeEnabled();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Collected cash/check" }).click();
  await save(page).click();
  await expect.poll(() => keys.length).toBe(2);
  expect(keys[0]).toMatch(UUID);
  expect(keys[1]).toMatch(UUID);
  expect(keys[1]).not.toBe(keys[0]);
});
