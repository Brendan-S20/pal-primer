// @vitest-environment happy-dom
//
// #1103, Rigel's QA on d7ff9867: a franchise opening its FIRST location, with
// the invite email failing, saw "Email not sent" and Copy link for about
// 600 ms and then lost them. Opening that location makes the organization a
// franchise parent, the page switches to its parent layout, and the
// provisioning card was remounted there with its result gone. The new owner
// had no way in and the franchise owner never learned the email failed.
//
// Driven through the real Royalties page and the real provisioning card; only
// the server functions and the page's unrelated panels are stand-ins.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LINK = "https://app.houndstack.test/invite/a1b2c3d4e5f6";
const OWNER = "owner@north.test";

const h = vi.hoisted(() => ({
  isParent: false,
  provisioned: [] as unknown[],
  copied: [] as string[],
}));

vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
  Link: () => null,
}));
vi.mock("sonner", () => ({ toast: { success: () => {}, error: () => {} } }));
vi.mock("@/components/ConfirmDialog", () => ({
  useConfirmDialog: () => ({ confirm: async () => true, dialog: null }),
}));
vi.mock("@/lib/franchise-provision.functions", () => ({
  provisionFranchiseLocation: async ({ data }: { data: { name: string } }) => {
    h.provisioned.push(data);
    // provision_franchise_location marks the caller as a franchise parent.
    h.isParent = true;
    return {
      organizationId: "new-location-org",
      name: data.name,
      invited: [{ email: OWNER, role: "owner", emailed: false, link: LINK }],
    };
  },
}));
vi.mock("@/lib/franchise.functions", () => ({
  getFranchiseContext: async () => ({ isParent: h.isParent, org: { name: "North Franchise" } }),
  getFranchiseRollup: async () => ({ rows: [] }),
  getFranchiseTrend: async () => ({ locations: [], weeks: [] }),
  markSelfAsFranchiseParent: async () => ({}),
  getFranchiseRoyaltySettings: async () => ({ children: [] }),
  setChildRoyaltyRate: async () => ({}),
  generateRoyaltyInvoices: async () => ({}),
  listRoyaltyInvoices: async () => ({ invoices: [] }),
  setRoyaltyInvoiceStatus: async () => ({}),
  getFranchiseAdjustments: async () => ({ rows: [] }),
}));
vi.mock("@/components/PlanGate", () => ({
  PlanGate: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/HelpTip", () => ({ HelpTip: () => null }));
vi.mock("@/components/FranchiseLinkCodes", () => ({ FranchiseLinkCodes: () => null }));
vi.mock("@/components/FranchiseLocationInvites", () => ({ FranchiseLocationInvites: () => null }));
vi.mock("@/components/PaymentRouting", () => ({ PaymentRouting: () => null }));
vi.mock("@/components/FranchiseAdjustmentTrail", () => ({ FranchiseAdjustmentTrail: () => null }));
vi.mock("@/components/FranchiseSettlementStatements", () => ({
  FranchiseSettlementStatements: () => null,
}));
vi.mock("@/components/FranchiseLocationDrawer", () => ({ FranchiseLocationDrawer: () => null }));

import { Route } from "@/routes/_authenticated/franchise";

let root: Root;
let host: HTMLElement;

const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
};

function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  set.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const button = (label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);

beforeEach(async () => {
  h.isParent = false;
  h.provisioned = [];
  h.copied = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (t: string) => void h.copied.push(t) },
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Page = (Route as unknown as { options: { component: ComponentType } }).options.component;
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(Page)));
  });
  await settle();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("a franchise opening its first location", () => {
  it("still shows the failed email and the link to copy after the page becomes a parent", async () => {
    // Not yet a franchise: the page offers the card in its first-time layout.
    expect(host.textContent).not.toContain("Royalties & rollup");
    type(host.querySelector<HTMLInputElement>("#loc-name")!, "North Austin");
    type(host.querySelector<HTMLInputElement>('input[type="email"]')!, OWNER);

    await act(async () => {
      button("Open location")!.click();
    });
    await settle();

    expect(h.provisioned).toHaveLength(1);
    // The page has switched to the parent layout...
    expect(host.textContent).toContain("Royalties & rollup");
    // ...and the result is still there to act on.
    expect(host.textContent).toContain("North Austin is open");
    expect(host.textContent).toContain("Email not sent");
    expect(host.textContent).toContain("We couldn't email one address.");
    const copy = button("Copy link");
    expect(copy).toBeDefined();

    await act(async () => {
      copy!.click();
    });
    expect(h.copied).toEqual([LINK]);
  });
});
