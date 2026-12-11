// @vitest-environment happy-dom
// #1317: when the time clock's read failed and nothing was held, `staff` was
// false and the More row and the My Day banner vanished with no word. They now
// say the clock could not load, with Retry.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import en from "@/lib/i18n/locales/en";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  get: vi.fn(async (): Promise<unknown> => {
    throw new Error("relation staff does not exist (RAW-DB-TEXT)");
  }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/time-clock.functions", () => ({
  getMyClock: h.get,
  clockIn: vi.fn(),
  clockOut: vi.fn(),
}));
vi.mock("@/lib/offline/useQueuedClock", () => ({ useQueuedClock: () => [] }));
vi.mock("@/lib/offline/queued-clock-state", () => ({
  withQueuedClock: (entries: unknown[]) => ({ entries, open: null, queued: null }),
}));
vi.mock("@/lib/offline/queue", () => ({ enqueueAction: vi.fn() }));
vi.mock("@/lib/offline/action-owner", () => ({ resolveOfflineUserId: async () => "u1" }));
vi.mock("@/lib/offline/connectivity", () => ({ isDefinitelyOffline: () => false }));
vi.mock("@/lib/i18n", () => ({ useIntlLocale: () => "en-US" }));

const { OffTheClockBanner, TimeClockMoreRow, TimeClockSidebarItem } =
  await import("@/components/TimeClock");
const { SidebarProvider, SidebarMenu } = await import("@/components/ui/sidebar");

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
async function mount(node: React.ReactElement) {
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
        node,
      ),
    );
  });
  await flush();
}
const text = () => document.body.textContent ?? "";
const retryButton = () =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === "Retry");

describe("a time clock whose status failed to load", () => {
  it("the My Day banner says so, with Retry and no raw text", async () => {
    await mount(createElement(OffTheClockBanner, { visitsToday: 3 }));
    expect(text()).toContain("Couldn't load the time clock.");
    expect(text()).not.toContain("RAW-DB-TEXT");
    expect(JSON.stringify((console.error as any).mock.calls)).not.toContain("RAW-DB-TEXT");
    expect(retryButton()).toBeTruthy();
  });

  it("the banner stays away on a day with nothing booked", async () => {
    await mount(createElement(OffTheClockBanner, { visitsToday: 0 }));
    expect(text()).toBe("");
  });

  it("the More row says so too, and Retry loads the clock", async () => {
    await mount(createElement(TimeClockMoreRow, { onSelect: () => {} }));
    expect(text()).toContain("Couldn't load the time clock.");
    h.get.mockResolvedValueOnce({
      staff: true,
      timezone: "America/Detroit",
      entries: [],
      visitsCompletedToday: 0,
    });
    await act(async () => retryButton()!.click());
    await flush();
    expect(text()).not.toContain("Couldn't load");
    expect(document.querySelector("[data-time-clock-row]")).toBeTruthy();
  });

  it("the desktop sidebar says so too, with Retry, and the icon rail keeps a tap to retry", async () => {
    const item = (collapsed: boolean) =>
      createElement(
        SidebarProvider,
        null,
        createElement(SidebarMenu, null, createElement(TimeClockSidebarItem, { collapsed })),
      );
    await mount(item(false));
    expect(text()).toContain("Couldn't load the time clock.");
    expect(text()).not.toContain("RAW-DB-TEXT");
    h.get.mockResolvedValueOnce({
      staff: true,
      timezone: "America/Detroit",
      entries: [],
      visitsCompletedToday: 0,
    });
    await act(async () => retryButton()!.click());
    await flush();
    expect(text()).not.toContain("Couldn't load");
    expect(document.querySelector("[data-time-clock-row]")).toBeTruthy();
  });

  it("the collapsed sidebar rail offers Retry without drawing the box", async () => {
    await mount(
      createElement(
        SidebarProvider,
        null,
        createElement(SidebarMenu, null, createElement(TimeClockSidebarItem, { collapsed: true })),
      ),
    );
    const b = document.querySelector("[data-time-clock-load-error]") as HTMLButtonElement;
    expect(b).toBeTruthy();
    expect(b.getAttribute("aria-label")).toContain("Couldn't load the time clock.");
  });

  it("an account with no staff record still draws nothing and no error", async () => {
    h.get.mockResolvedValueOnce({ staff: false });
    await mount(createElement(TimeClockMoreRow, { onSelect: () => {} }));
    expect(text()).toBe("");
  });
});
