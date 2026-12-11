// @vitest-environment happy-dom
//
// #1459. Neighbors walk mode took a door out of the queue as soon as it was
// answered, before the server did. A save that failed showed "Not saved. Try
// again." but the door stayed gone for the rest of the walk, its answer never
// recorded. It now comes back into the queue when the save fails. And a
// failed delete said nothing at all; it now says the same "Not saved".
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  update: vi.fn(),
  del: vi.fn(),
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    message: vi.fn(),
  }),
}));

vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (options: unknown) => ({ options }),
}));
vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: (f: unknown) => f,
}));
vi.mock("@/hooks/useMyRole", () => ({
  usePermissions: () => ({ can: () => true, role: "owner", loading: false }),
}));
vi.mock("@/components/NeighborMap", () => ({ NeighborMap: () => null }));
vi.mock("@/components/signup/SignupFlow", () => ({ SignupFlow: () => null }));
vi.mock("@/components/AddressAutocomplete", () => ({ AddressAutocomplete: () => null }));
vi.mock("@/components/ConfirmButton", () => ({
  ConfirmButton: ({ onConfirm, title }: { onConfirm: () => void; title: string }) =>
    createElement("button", { "data-confirm": title, onClick: onConfirm }, title),
}));

const door = (id: string, address_line: string) => ({
  id,
  seed_client_id: null,
  seed_client_name: null,
  address_line,
  latitude: null,
  longitude: null,
  status: "new" as const,
  notes: null,
  contacted_at: null,
  created_at: "2026-12-01T00:00:00Z",
});
const rows = [door("d-1", "1 Elm St"), door("d-2", "2 Elm St")];

vi.mock("@/lib/neighbors.functions", () => ({
  listNeighborLeads: vi.fn(async () => ({ rows, summary: { total: rows.length } })),
  listCanvassSeedClients: vi.fn(async () => ({ clients: [] })),
  addNeighborLead: vi.fn(),
  updateNeighborLead: h.update,
  deleteNeighborLead: h.del,
  seedNeighborsForClient: vi.fn(),
  getCanvassSignupTarget: vi.fn(async () => null),
}));

import { Route } from "@/routes/_authenticated/neighbors";

let root: Root | null = null;
let host: HTMLElement;

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
});

async function flush() {
  for (let i = 0; i < 5; i++) await act(async () => await new Promise((r) => setTimeout(r, 0)));
}
async function mount() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const Page = (Route as unknown as { options: { component: () => JSX.Element } }).options
    .component;
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client: qc }, createElement(Page)));
  });
  await flush();
}
const button = (label: string | RegExp) => {
  const b = [...host.querySelectorAll("button")].find((x) =>
    typeof label === "string" ? x.textContent?.trim() === label : label.test(x.textContent ?? ""),
  );
  if (!b) throw new Error(`no button ${label}`);
  return b;
};
async function click(el: Element) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush();
}
const shownDoor = () => host.querySelector(".text-xl.font-semibold")?.textContent;

describe("walk mode, answering a door", () => {
  it("puts the door back in the queue when its answer did not save", async () => {
    h.update.mockRejectedValue(new Error("Failed to fetch"));
    await mount();
    await click(button(/^Walk mode \(2\)/));
    expect(shownDoor()).toBe("1 Elm St");

    await click(button("Interested"));

    expect(h.update).toHaveBeenCalledTimes(1);
    expect(h.toast.error).toHaveBeenCalled();
    expect(shownDoor()).toBe("1 Elm St");
    expect(host.textContent).toContain("Door 1 of 2");
  });

  it("moves on to the next door when it saved", async () => {
    h.update.mockResolvedValue({ ok: true });
    await mount();
    await click(button(/^Walk mode \(2\)/));
    await click(button("Interested"));

    expect(shownDoor()).toBe("2 Elm St");
    expect(host.textContent).toContain("Door 1 of 1");
  });
});

describe("deleting an entry", () => {
  it("says it was not saved when the delete failed", async () => {
    h.del.mockRejectedValue(new Error("Failed to fetch"));
    await mount();
    const del = host.querySelector('[data-confirm="Delete this entry?"]');
    expect(del).not.toBeNull();
    await click(del!);

    expect(h.del).toHaveBeenCalledTimes(1);
    expect(h.toast.error).toHaveBeenCalledTimes(1);
  });
});
