// @vitest-environment happy-dom
// #1357: a failed Alerts read said "all caught up", and a failed quote or lead
// read showed the database's text.
import { describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/components/NotificationPrefs", () => ({ NotificationPrefs: () => null }));
vi.mock("@/lib/notifications-center.functions", () => ({
  listMyNotifications: vi.fn(async () => {
    throw new Error('relation "notifications" does not exist');
  }),
  markNotificationRead: vi.fn(),
  markAllNotificationsRead: vi.fn(),
  deleteNotification: vi.fn(),
}));

import { Route } from "@/routes/_authenticated/notifications";
import { loadFailed } from "@/lib/portal-error";
import "@/lib/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const LOAD = "This page didn't load. Check your connection and try again.";

describe("a read that failed", () => {
  it("shows the load sentence and Retry on Alerts, not 'all caught up'", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const host = document.createElement("div");
    const root = createRoot(host);
    const Page = (Route as unknown as { options: { component: () => JSX.Element } }).options
      .component;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    act(() => root.render(createElement(QueryClientProvider, { client: qc }, createElement(Page))));
    for (let i = 0; i < 5; i++) await act(async () => await new Promise((r) => setTimeout(r, 0)));
    expect(host.textContent).toContain(LOAD);
    expect(host.textContent).toContain("Retry");
    expect(host.textContent).not.toMatch(/caught up|does not exist/i);
    act(() => root.unmount());
    vi.restoreAllMocks();
  });

  it("throws the load sentence for a refused server read, with the text in the log", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const raw = { code: "42703", message: "column quotes.nope does not exist" };
    expect(loadFailed(raw, "getQuote").message).toBe(LOAD);
    expect(log).toHaveBeenCalledWith("getQuote: read failed", "42703", raw.message);
    log.mockRestore();
  });
});
