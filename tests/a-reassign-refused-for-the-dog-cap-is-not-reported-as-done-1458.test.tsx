// @vitest-environment happy-dom
//
// #1458. reassignVisit answers a dog cap refusal without throwing:
// { ok: false, overCap }, and nothing was saved (#731). The client's Visits
// tab ignored that answer. Reassigning one visit said "Visit reassigned" and
// closed the drawer; the bulk bar counted every refused visit as reassigned.
// The visit drawer on the board already asks first ("Over the dog cap",
// "Assign anyway") and says "Not reassigned." on Cancel; this tab now does
// the same, and the bulk bar counts a refusal as a failure.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  reassign: vi.fn(),
  confirm: vi.fn(),
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    message: vi.fn(),
  }),
}));

vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: (f: unknown) => f,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: {} },
  isImpersonationTab: () => false,
}));
vi.mock("@/hooks/useOrgToday", () => ({
  useOrgToday: () => "2026-11-24",
  useOrgTimezone: () => "America/Detroit",
}));
vi.mock("@/hooks/useMyRole", () => ({
  usePermissions: () => ({ can: () => true, role: "owner", loading: false }),
}));
vi.mock("@/components/CommercialOnly", () => ({
  useServiceLines: () => ({ lines: [], known: true }),
}));
vi.mock("@/components/OneOffVisitDialog", () => ({ OneOffVisitDialog: () => null }));
vi.mock("@/components/BookGroomDialog", () => ({ BookGroomDialog: () => null }));
vi.mock("@/hooks/useStartPoints", () => ({ useStartPoints: () => undefined }));
// The drawer's body inline, and every confirm answered by the test.
vi.mock("@/components/client-detail/EditDrawer", () => ({
  EditDrawer: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? createElement("div", { "data-testid": "drawer" }, children) : null,
  DrawerFooter: ({ children }: { children: React.ReactNode }) =>
    createElement("div", null, children),
}));
vi.mock("@/components/ConfirmDialog", () => ({
  useConfirmDialog: () => ({ confirm: h.confirm, dialog: null }),
}));
vi.mock("@/lib/visits.functions", async (orig) => ({
  ...(await orig<typeof import("@/lib/visits.functions")>()),
  reassignVisit: h.reassign,
  listStaff: vi.fn(async () => ({
    staff: [
      { id: "s-old", display_name: "Old Walker" },
      { id: "s-full", display_name: "Full Walker" },
    ],
  })),
}));
vi.mock("@/lib/clients.functions", async (orig) => ({
  ...(await orig<typeof import("@/lib/clients.functions")>()),
  listClientHolds: vi.fn(async () => ({ holds: [] })),
}));

import { VisitsTab } from "@/components/client-detail/VisitsTab";

const overCap = { walker: "Full Walker", cap: 4, dogs: 5, day: "2030-01-15" };
const refused = { ok: false, skipped: false, clash: null, lessonClashes: [], overCap };
const saved = { ok: true, skipped: false, clash: null, lessonClashes: [] };

const visit = (id: string) => ({
  id,
  status: "scheduled",
  scheduled_on: "2030-01-15",
  property_id: "p-1",
  assigned_staff_id: "s-old",
  start_time: "09:00:00",
  duration_min: 30,
  properties: { street: "200 Test Ave" },
});

let root: Root | null = null;
let host: HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
});

async function flush() {
  for (let i = 0; i < 5; i++) await act(async () => await new Promise((r) => setTimeout(r, 0)));
}

async function mount(visits: object[]) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root!.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(VisitsTab, { visits, isLoading: false, clientId: "c-1", canCorrect: true }),
      ),
    );
  });
  await flush();
}

const button = (label: string) => {
  const b = [...host.querySelectorAll("button")].find((x) => x.textContent?.trim() === label);
  if (!b) throw new Error(`no button "${label}"`);
  return b;
};
async function click(el: Element) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush();
}
async function pick(selectId: string, value: string) {
  const sel = host.querySelector<HTMLSelectElement>(`#${selectId}`)!;
  await act(async () => {
    sel.value = value;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function submit(selectId: string) {
  const form = host.querySelector(`#${selectId}`)!.closest("form")!;
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await flush();
}

async function openReassign() {
  await mount([visit("v-1")]);
  await click(host.querySelector("tbody tr")!);
  await click(button("Reassign…"));
  await pick("va-staff", "s-full");
  await submit("va-staff");
}

describe("one visit, reassigned to a walker at their dog cap", () => {
  it("asks first, and Cancel says it was not reassigned and leaves the drawer open", async () => {
    h.reassign.mockResolvedValue(refused);
    h.confirm.mockResolvedValue(false);
    await openReassign();

    expect(h.reassign).toHaveBeenCalledTimes(1);
    expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Over the dog cap" }));
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(h.toast).toHaveBeenCalledWith("Not reassigned.");
    expect(host.querySelector("[data-testid=drawer]")).not.toBeNull();
    expect(host.querySelector("#va-staff")).not.toBeNull();
  });

  it("Assign anyway sends it again confirmed, and only then says reassigned", async () => {
    h.reassign.mockResolvedValueOnce(refused).mockResolvedValueOnce(saved);
    h.confirm.mockResolvedValue(true);
    await openReassign();

    expect(h.reassign).toHaveBeenCalledTimes(2);
    expect(h.reassign.mock.calls[1][0].data).toMatchObject({
      visitId: "v-1",
      staffId: "s-full",
      overCapAcknowledged: true,
    });
    expect(h.toast.success).toHaveBeenCalledWith("Visit reassigned");
  });
});

describe("bulk reassign with some visits refused for the dog cap", () => {
  it("counts a refusal as failed, not reassigned", async () => {
    h.reassign.mockImplementation(async ({ data }: { data: { visitId: string } }) =>
      data.visitId === "v-2" ? refused : saved,
    );
    await mount([visit("v-1"), visit("v-2")]);
    const boxes = host.querySelectorAll<HTMLElement>("tbody [role=checkbox]");
    expect(boxes.length).toBe(2);
    for (const b of boxes) await click(b);
    await click(button("Reassign to tech…"));
    await pick("bulk-staff", "s-full");
    await submit("bulk-staff");

    expect(h.reassign).toHaveBeenCalledTimes(2);
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(h.toast.error).toHaveBeenCalledWith("Reassigned 1 of 2 visits, 1 failed");
  });
});
