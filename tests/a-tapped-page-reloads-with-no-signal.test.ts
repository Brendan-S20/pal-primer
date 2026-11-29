// A notification tap loads /my-day?…&tapped=1 and the app takes the flag out of
// the address at once. The service worker had saved the page under the tagged
// address, so a reload with no signal found nothing (#1011).
//
// This runs the app-shell rule from vite.config.ts through Workbox's own
// NetworkFirst, with an in-memory cache and a network that can be switched off.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { takeWebTap } from "@/lib/pending-deep-link";

type Rule = {
  urlPattern: (o: { request: { mode: string }; url: URL; sameOrigin: boolean }) => boolean;
  options: { cacheName: string; plugins?: Record<string, (...args: never[]) => unknown>[] };
};
const pwa = vi.hoisted(() => ({ rules: [] as unknown[] }));
vi.mock("vite-plugin-pwa", () => ({
  VitePWA: (options: { workbox: { runtimeCaching: unknown[] } }) => {
    pwa.rules = options.workbox.runtimeCaching;
    return { name: "vite-plugin-pwa" };
  },
}));
vi.mock("@lovable.dev/vite-tanstack-config", () => ({ defineConfig: (c: unknown) => c }));

const ORIGIN = "https://app.houndstack.com";
const DAY = "date=2026-12-02&visit=3f1c9a52-7d1e-4a8b-9c0d-2b6e5f4a1c77";

const saved = new Map<string, Response>();
let online = true;
const fetched: string[] = [];
const urlOf = (r: Request | string) => (typeof r === "string" ? r : r.url);

async function appShell() {
  const rule = (pwa.rules as Rule[]).find((r) => r.options.cacheName === "app-shell")!;
  // The build writes each plugin function into sw.js as text. Rebuilding it
  // from its text fails here if it leans on anything outside itself.
  const plugins = (rule.options.plugins ?? []).map((plugin) =>
    Object.fromEntries(
      Object.entries(plugin).map(([name, fn]) => [name, new Function(`return (${fn})`)()]),
    ),
  );
  const { NetworkFirst } = await import("workbox-strategies");
  const strategy = new NetworkFirst({ cacheName: "app-shell", plugins });
  return async (path: string): Promise<string | null> => {
    const waits: Promise<unknown>[] = [];
    const event = new (globalThis as unknown as { FetchEvent: new () => FetchEvent }).FetchEvent();
    event.waitUntil = (p: Promise<unknown>) => void waits.push(p);
    const [response, done] = strategy.handleAll({ event, request: new Request(ORIGIN + path) });
    try {
      const text = await (await response).text();
      await done;
      return text;
    } catch (e) {
      // Only a dead network may fail a load; anything else is this file's fault.
      if (online) throw e;
      await done.catch(() => {});
      return null;
    }
  };
}

beforeAll(async () => {
  vi.stubGlobal("self", globalThis);
  vi.stubGlobal("location", new URL(ORIGIN));
  class ExtendableEvent {}
  vi.stubGlobal("ExtendableEvent", ExtendableEvent);
  vi.stubGlobal("FetchEvent", class extends ExtendableEvent {});
  const cache = {
    put: async (r: Request | string, res: Response) => void saved.set(urlOf(r), res),
    match: async (r: Request | string) => saved.get(urlOf(r))?.clone(),
  };
  vi.stubGlobal("caches", {
    open: async () => cache,
    match: async (r: Request | string) => cache.match(r),
  });
  vi.stubGlobal("fetch", async (r: Request | string) => {
    if (!online) throw new TypeError("Failed to fetch");
    fetched.push(urlOf(r));
    return new Response(`page for ${urlOf(r)}`, { status: 200 });
  });
  await import("../vite.config");
});

beforeEach(() => {
  saved.clear();
  fetched.length = 0;
  online = true;
});

/** The address a window shows after the app has taken the flag out of it. */
const afterTheApp = (path: string) => `/my-day?${new URLSearchParams(takeWebTap(path)!)}`;

describe("a page opened by a notification tap, reloaded with no signal", () => {
  it.each([`/my-day?${DAY}&tapped=1`, `/my-day?staff=s1&${DAY}&tapped=1`, "/my-day?tapped=1"])(
    "serves the saved page: %s",
    async (tap) => {
      const load = await appShell();
      const page = await load(tap);
      expect(page).toContain("page for");
      online = false;
      const reload = afterTheApp(tap).replace(/\?$/, "");
      expect(reload).not.toContain("tapped");
      expect(await load(reload)).toBe(page);
    },
  );

  it("serves the same tap again", async () => {
    const load = await appShell();
    const page = await load(`/my-day?${DAY}&tapped=1`);
    expect(page).toContain("page for");
    online = false;
    expect(await load(`/my-day?${DAY}&tapped=1`)).toBe(page);
  });

  it("serves a tap on a day that was saved without the flag", async () => {
    const load = await appShell();
    const page = await load(`/my-day?${DAY}`);
    expect(page).toContain("page for");
    online = false;
    expect(await load(`/my-day?${DAY}&tapped=1`)).toBe(page);
  });

  it("still asks the server for the address as tapped", async () => {
    const load = await appShell();
    await load(`/my-day?${DAY}&tapped=1`);
    expect(fetched).toEqual([`${ORIGIN}/my-day?${DAY}&tapped=1`]);
  });

  it("does not serve another day's page", async () => {
    const load = await appShell();
    await load(`/my-day?${DAY}&tapped=1`);
    online = false;
    expect(await load("/my-day?date=2026-12-03")).toBeNull();
  });

  it("leaves every other page's address alone", async () => {
    const load = await appShell();
    await load("/clients?tapped=1");
    expect([...saved.keys()]).toEqual([`${ORIGIN}/clients?tapped=1`]);
  });
});
