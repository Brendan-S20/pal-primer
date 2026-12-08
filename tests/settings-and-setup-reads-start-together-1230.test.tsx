// @vitest-environment happy-dom
// #1230 item 3: Settings → Invoicing asked for its sales tax only after its
// payment terms had answered, /setup step 1 asked for the stored hours only
// after the setup progress had, and the header avatar drew "?" until the
// profile arrived.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const { state, read } = vi.hoisted(() => {
  const state = { calls: [] as string[], fail: false };
  const read = (name: string) => () => {
    state.calls.push(name);
    return state.fail ? Promise.reject(new Error("down")) : new Promise(() => {});
  };
  return { state, read };
});
vi.mock("@/lib/users.functions", () => ({}));
vi.mock("@/lib/org.functions", () => ({ getOrgBranding: read("branding") }));
vi.mock("@/lib/portal-change.functions", () => ({}));
vi.mock("@/lib/portal-booking.functions", () => ({}));
vi.mock("@/lib/automation.functions", () => ({ getAutomationSettings: read("automation") }));
vi.mock("@/lib/sales-tax.functions", () => ({ getSalesTaxSettings: read("sales-tax") }));
vi.mock("@/lib/visits.functions", () => ({ getDispatchSettings: read("dispatch") }));

import { QueryClient } from "@tanstack/react-query";
import {
  INVOICING_PAGE_KEYS,
  SETUP_BUSINESS_KEYS,
  prefetchInvoicingPage,
  prefetchSetupBusinessStep,
} from "@/lib/settings-prefetch";
import { UserAvatar } from "@/components/UserAvatar";

const src = (rel: string) => readFileSync(join(import.meta.dirname, "..", rel), "utf8");
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

beforeEach(() => {
  state.calls = [];
  state.fail = false;
});

describe("Settings → Invoicing", () => {
  it("asks for both reads at once, before either has answered", () => {
    prefetchInvoicingPage(client(), "owner");
    expect(state.calls).toEqual(["automation", "sales-tax"]);
  });

  it("asks nothing for a role that cannot open the page", () => {
    for (const role of ["tech", "dispatcher", null] as const) {
      prefetchInvoicingPage(client(), role);
    }
    expect(state.calls).toEqual([]);
  });

  it("leaves no cached error for the page to throw", async () => {
    state.fail = true;
    const qc = client();
    prefetchInvoicingPage(qc, "owner");
    await new Promise((r) => setTimeout(r, 0));
    expect(qc.getQueryState(INVOICING_PAGE_KEYS.automation)).toBeUndefined();
    expect(qc.getQueryState(INVOICING_PAGE_KEYS.salesTax)).toBeUndefined();
  });

  it("is started by the route, under the keys the page reads", () => {
    const page = src("src/routes/_authenticated/settings.invoicing.tsx");
    expect(page).toContain("prefetchInvoicingPage(context.queryClient");
    expect(page).toContain(`const key = ["${INVOICING_PAGE_KEYS.automation[0]}"]`);
    expect(page).toContain(`const taxKey = ["${INVOICING_PAGE_KEYS.salesTax[0]}"]`);
  });
});

describe("/setup step 1", () => {
  it("asks for the business and the stored hours when it is, or may be, the step", () => {
    for (const step of [undefined, "business"]) {
      state.calls = [];
      prefetchSetupBusinessStep(client(), "office_manager", step);
      expect(state.calls).toEqual(["branding", "dispatch"]);
    }
  });

  it("asks nothing for another step, or a role without setup", () => {
    prefetchSetupBusinessStep(client(), "owner", "zones");
    prefetchSetupBusinessStep(client(), "tech", undefined);
    expect(state.calls).toEqual([]);
  });

  it("is started by the route, under the keys the panel reads", () => {
    const page = src("src/routes/_authenticated/setup.tsx");
    expect(page).toContain("prefetchSetupBusinessStep(context.queryClient");
    for (const [key] of Object.values(SETUP_BUSINESS_KEYS)) {
      // With the prefetch's staleTime, or an answer already in is asked for again.
      expect(page).toMatch(
        new RegExp(
          `queryKey: \\["${key}"\\],\\s+queryFn: [^\\n]+\\s+staleTime: SETTINGS_PREFETCH_STALE_MS`,
        ),
      );
    }
  });
});

describe("the account avatar", () => {
  it('draws no "?" while the profile is on its way', () => {
    expect(renderToStaticMarkup(<UserAvatar name={undefined} loading />)).not.toContain("?");
    expect(renderToStaticMarkup(<UserAvatar name={undefined} />)).toContain("?");
  });

  it("is told when it is loading in the header and the phone's More sheet", () => {
    expect(src("src/components/AccountMenu.tsx")).toContain("loading={loading}");
    expect(src("src/components/MobileTabBar.tsx")).toContain("loading={meLoading}");
  });
});
