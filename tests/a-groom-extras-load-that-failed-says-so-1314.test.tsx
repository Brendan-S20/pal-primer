// @vitest-environment happy-dom
// #1314: GroomVisitExtras drew nothing when its load failed, which reads the
// same as "no add-ons booked". It now says it could not load, with Retry.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import en from "@/lib/i18n/locales/en";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  get: vi.fn(async (): Promise<unknown> => {
    throw new Error("relation groom_addons does not exist (RAW-DB-TEXT)");
  }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/groom-visit-extras.functions", () => ({
  getGroomVisitExtras: h.get,
  setGroomAddonDone: vi.fn(),
}));
vi.mock("@/lib/offline/action-owner", () => ({ resolveOfflineUserId: async () => "u1" }));
vi.mock("@/lib/offline/groom-queue", () => ({
  forgetQueuedGroomAddon: vi.fn(),
  queueGroomAddon: vi.fn(),
  queuedGroomAddons: async () => new Map(),
}));

const { GroomVisitExtras } = await import("@/components/my-day/GroomVisitExtras");

let root: Root | null = null;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});
const flush = async () => {
  for (let i = 0; i < 8; i++) await act(async () => await new Promise((r) => setTimeout(r, 0)));
};
async function mount() {
  await i18next.use(initReactI18next).init({
    lng: "en",
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => {
    root!.render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
        createElement(GroomVisitExtras, { visitId: "v1", canWrite: true }),
      ),
    );
  });
  await flush();
}
const text = () => document.body.textContent ?? "";

describe("a groom visit whose extras failed to load", () => {
  it("says it could not load, offers Retry, and shows no raw text", async () => {
    await mount();
    expect(text()).toContain("Couldn't load this visit's add-ons.");
    expect(text()).not.toContain("RAW-DB-TEXT");
    expect(JSON.stringify((console.error as any).mock.calls)).not.toContain("RAW-DB-TEXT");
    expect([...document.querySelectorAll("button")].some((b) => b.textContent === "Retry")).toBe(
      true,
    );
  });

  it("logs the failure once, not on every render", async () => {
    await mount();
    const logged = () =>
      (console.error as any).mock.calls.filter((c: unknown[]) =>
        String(c[0]).includes("groom visit extras failed to load"),
      ).length;
    expect(logged()).toBe(1);
    await flush();
    expect(logged()).toBe(1);
  });

  it("Retry shows the van info and add-ons once the server answers", async () => {
    await mount();
    h.get.mockResolvedValueOnce({
      visitId: "v1",
      van: { power: true, water: false },
      addons: [{ addonServiceId: "a1", name: "Teeth brushing", quantity: 1, done: false }],
      canMark: true,
    });
    const retry = [...document.querySelectorAll("button")].find((b) => b.textContent === "Retry")!;
    await act(async () => retry.click());
    await flush();
    expect(text()).toContain("Teeth brushing");
    expect(text()).not.toContain("Couldn't load");
  });

  it("a null answer (nothing to show) still draws nothing", async () => {
    h.get.mockResolvedValueOnce(null);
    await mount();
    expect(text()).toBe("");
  });
});
