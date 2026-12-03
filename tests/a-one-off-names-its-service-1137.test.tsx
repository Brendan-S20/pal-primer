// @vitest-environment happy-dom
//
// #1137 item 4: the one-off "Book a visit" dialog on the client page. A
// business with one service (scoop-only, the usual new account) saw no service
// picker, and the client's Visits tab showed "-" for the booked visit's service
// until a reload, because the subscriptions it names services from were not
// fetched again after booking. The service is saved on the visit's one_time
// subscription (existing column); no migration.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { OneOffVisitDialog } from "@/components/OneOffVisitDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CLIENT = "aaaaaaaa-0000-4000-8000-000000000001";
const PROP = "a1a1a1a1-0000-4000-8000-000000000001";
const WASTE = "55555555-0000-4000-8000-000000000001";

const h = vi.hoisted(() => ({
  create: vi.fn(async (_a: { data: Record<string, unknown> }): Promise<unknown> => ({
    ok: true,
    visitId: "v1",
  })),
}));

vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@tanstack/react-router", () => ({ Link: (p: { children?: unknown }) => p.children }));
vi.mock("@/hooks/useOrgToday", () => ({ useOrgToday: () => "2026-11-25" }));
vi.mock("@/hooks/useMyRole", () => ({
  usePermissions: () => ({
    can: () => true,
    role: "owner",
    loading: false,
    permissions: ["manage_pricing", "manage_settings"],
  }),
}));
vi.mock("@/components/CommercialOnly", () => ({ usePickerLines: () => undefined }));
vi.mock("@/components/ClientSearchPicker", () => ({ ClientSearchPicker: () => null }));
vi.mock("@/lib/properties.functions", () => ({
  listPropertiesForClient: async () => ({
    properties: [{ id: PROP, street: "1 Alpha St", label: null, archived_at: null }],
  }),
}));
vi.mock("@/lib/services.functions", () => ({
  listServices: async () => ({
    services: [{ id: WASTE, name: "Pet waste removal", service_line: "pet_waste", active: true }],
  }),
}));
vi.mock("@/lib/visits.functions", () => ({
  listStaff: async () => ({ staff: [] }),
  oneOffSetPrice: async () => ({ cents: 5000 }),
  createOneOffVisit: (a: { data: Record<string, unknown> }) => h.create(a),
}));
vi.mock("@/lib/server-outcome", () => ({
  toastServerError: () => {},
  toastServerOutcome: () => "ok",
}));

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  h.create.mockClear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

async function settle() {
  for (let i = 0; i < 4; i++)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
}

describe("#1137 item 4: a one-off visit names its service", () => {
  it("a business with one service sees it in the dialog and books it on the visit", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client: qc },
          createElement(OneOffVisitDialog, {
            open: true,
            clientId: CLIENT,
            onOpenChange: () => {},
          }),
        ),
      );
    });
    await settle();
    const picker = document.body.querySelector<HTMLSelectElement>("#oo-service");
    expect(picker).not.toBeNull();
    expect(picker!.value).toBe(WASTE);
    expect(picker!.textContent).toMatch(/Pet waste removal/);
    const book = [...document.body.querySelectorAll("button")].find((b) =>
      /Book the visit/.test(b.textContent ?? ""),
    )!;
    expect(book.disabled).toBe(false);
    await act(async () => book.click());
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.create.mock.calls[0][0].data).toMatchObject({ serviceId: WASTE, propertyId: PROP });
  });

  it("the Visits tab fetches the client's subscriptions again after a booking", () => {
    const tab = readFileSync(
      resolve(__dirname, "../src/components/client-detail/VisitsTab.tsx"),
      "utf8",
    );
    const booked = tab.slice(tab.indexOf("const booked"), tab.indexOf("const booked") + 600);
    expect(booked).toMatch(/invalidateQueries\(\{ queryKey: \["subs", clientId\] \}\)/);
  });
});
