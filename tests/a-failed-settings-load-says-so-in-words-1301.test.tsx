// @vitest-environment happy-dom
// #1301: Automation, Emails and Invoicing threw a failed load to the app-wide
// error page, which printed the server's own text. They now say the Settings
// load sentence, keep the page, and Try again loads it.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, Suspense, type ComponentType } from "react";

const RAW = 'relation "organizations" does not exist (SECRET-RAW-TEXT)';
const fail = vi.hoisted(() => ({ on: true }));

vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: (f: unknown) => f,
}));
vi.mock("@/lib/automation.functions", () => ({
  getAutomationSettings: async () => {
    if (fail.on) throw new Error(RAW);
    return { auto_invoice_enabled: true, invoice_net_days: 15, invoice_grace_days: 3 };
  },
  updateAutomationSettings: async () => ({}),
}));
vi.mock("@/lib/email-settings.functions", () => ({
  getEmailSettings: async () => {
    throw new Error(RAW);
  },
  updateEmailSettings: async () => ({}),
}));
vi.mock("@/lib/sales-tax.functions", () => ({
  getSalesTaxSettings: async () => ({ rateBps: 0, label: "Sales tax" }),
  updateSalesTaxSettings: async () => ({}),
}));

import { Route as Automation } from "@/routes/_authenticated/settings.automation";
import { Route as Emails } from "@/routes/_authenticated/settings.emails";
import { Route as Invoicing } from "@/routes/_authenticated/settings.invoicing";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: { root: Root; el: HTMLElement } | null = null;
afterEach(async () => {
  if (mounted) await act(async () => mounted!.root.unmount());
  mounted?.el.remove();
  mounted = null;
  fail.on = true;
  vi.restoreAllMocks();
});
const tick = () => act(() => new Promise<void>((r) => setTimeout(r, 10)));
const text = () => document.body.textContent ?? "";
async function until(check: () => unknown) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await tick();
  }
  throw new Error(`timed out; the page reads: ${text()}`);
}

async function open(route: { options: { component?: unknown } }, path: string) {
  const root = createRootRoute();
  const Page = route.options.component as ComponentType;
  const page = createRoute({
    getParentRoute: () => root,
    path,
    component: () => (
      <Suspense fallback={null}>
        <Page />
      </Suspense>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const el = document.body.appendChild(document.createElement("div"));
  const r = createRoot(el);
  mounted = { root: r, el };
  await act(async () =>
    r.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    ),
  );
}

describe("a failed Settings load", () => {
  it.each([
    ["Automation", Automation, "/settings/automation", "automation settings"],
    ["Emails", Emails, "/settings/emails", "email preferences"],
    ["Invoicing", Invoicing, "/settings/invoicing", "invoicing settings"],
  ])("%s says the Settings sentence and not the server's words", async (_n, route, path, what) => {
    await open(route as never, path);
    await until(() =>
      text().includes(`We could not load your saved ${what}. Nothing has been changed.`),
    );
    expect(text()).not.toContain("SECRET-RAW-TEXT");
    expect(text()).not.toContain("Something went wrong");
    expect(
      [...document.querySelectorAll("button")].some((b) => b.textContent === "Try again"),
    ).toBe(true);
  });

  it("Try again loads the page once the server answers", async () => {
    await open(Invoicing as never, "/settings/invoicing");
    await until(() => text().includes("We could not load your saved invoicing settings"));
    fail.on = false;
    const retry = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Try again",
    )!;
    await act(async () => retry.click());
    await until(() => document.getElementById("netdays"));
    expect(text()).not.toContain("We could not load");
  });
});
