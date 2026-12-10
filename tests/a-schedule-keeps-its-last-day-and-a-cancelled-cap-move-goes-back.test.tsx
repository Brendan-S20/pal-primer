// @vitest-environment happy-dom
//
// The Schedule (/routes) page, driven through its real component. Two
// behaviours from #1323 that were verified only by reading the code:
//
// (a) A refresh that fails AFTER a successful load keeps the last real day on
//     screen. `visitsLoaded` is `data !== undefined` and react-query keeps data
//     on a failed refetch, so the board must not swap to "Couldn't load this
//     day." or to an empty day.
//
// (b) Cancel on the dog-cap warning puts the dragged card back in the lane it
//     came from, and sends nothing more. The page drops its optimistic lanes and
//     rebuilds from the query data, which the drag must not have changed (#1312),
//     so this holds even when the refetch after Cancel fails too.
//
// Mocks are the same as tests/a-schedule-that-did-not-load-is-not-an-empty-day.test.tsx.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TODAY = "2026-12-10";

const listVisitsForDay = vi.fn();
const listStaff = vi.fn();
const reassignVisit = vi.fn();
const reorderRoute = vi.fn();

/** The board's DndContext props, so a test can finish a drag the way dnd-kit
 *  does: by calling the page's own onDragEnd with the card and its target. */
const dnd: { onDragEnd?: (e: unknown) => unknown } = {};

vi.mock("@tanstack/react-start", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useServerFn: (f: unknown) => f,
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
  useNavigate: () => vi.fn(),
  useRouterState: () => ({ location: { pathname: "/routes", search: {} } }),
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn() }),
}));
vi.mock("@/lib/visits.functions", () => ({
  listVisitsForDay: (...a: unknown[]) => listVisitsForDay(...a),
  listStaff: (...a: unknown[]) => listStaff(...a),
  reassignVisit: (...a: unknown[]) => reassignVisit(...a),
  reorderRoute: (...a: unknown[]) => reorderRoute(...a),
  completeVisitFromOffice: vi.fn(),
  bulkAssignVisits: vi.fn(),
  bulkRescheduleVisits: vi.fn(),
  getStaffUpcomingLoad: vi.fn(async () => ({})),
  redistributeStaffWork: vi.fn(),
  getDispatchSettings: vi.fn(async () => ({})),
}));
vi.mock("@/lib/properties.functions", () => ({ backfillPropertyGeocodes: vi.fn() }));
vi.mock("@/lib/weather.functions", () => ({ getWeatherForZones: vi.fn(async () => ({})) }));
vi.mock("@/lib/users.functions", () => ({
  listTimeOff: vi.fn(async () => ({ timeOff: [] })),
  setStaffRouting: vi.fn(),
}));
vi.mock("@/lib/walk-groups.functions", () => ({
  listWalksOverDogCap: vi.fn(async () => ({ walks: [] })),
}));
vi.mock("@/hooks/useOrgToday", () => ({
  useOrgToday: () => TODAY,
  useOrgTimezone: () => "America/Detroit",
}));
vi.mock("@/hooks/useMapHome", () => ({ useMapHome: () => [] }));
vi.mock("@/hooks/useStartPoints", () => ({ useStartPoints: () => ({ data: undefined }) }));
vi.mock("@/hooks/useDistanceUnit", () => ({ useDistanceUnit: () => "mi" }));
vi.mock("@/hooks/useMyRole", () => ({
  usePermissions: () => ({ can: () => true, role: "owner", loading: false }),
}));
vi.mock("@/components/CommercialOnly", () => ({
  useRoleLabel: () => (r: string | null | undefined) => r ?? "",
  useServiceLines: () => ({ petWaste: true, lines: ["pet_waste"] }),
}));
vi.mock("@/components/RouteMap", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return { ...real, RouteMap: () => null };
});
vi.mock("@/components/WeatherStrip", () => ({
  WeatherStrip: () => null,
  hasPrecipitationRisk: () => false,
}));
vi.mock("@/components/routes/StaffRoutingDialog", () => ({ StaffRoutingDialog: () => null }));
vi.mock("@/components/routes/AutoRoutingPanel", () => ({ AutoRoutingPanel: () => null }));
vi.mock("@/components/routes/GroupWalksPanel", () => ({ GroupWalksPanel: () => null }));
vi.mock("@/components/VisitDetailDrawer", () => ({ VisitDetailDrawer: () => null }));
vi.mock("@/components/OneOffVisitDialog", () => ({ OneOffVisitDialog: () => null }));
vi.mock("@dnd-kit/core", () => ({
  DndContext: (props: { children: ReactNode; onDragEnd?: (e: unknown) => unknown }) => {
    dnd.onDragEnd = props.onDragEnd;
    return createElement("div", null, props.children);
  },
  DragOverlay: () => null,
  PointerSensor: function PointerSensor() {},
  useSensor: () => ({}),
  useSensors: () => [],
  useDroppable: () => ({ setNodeRef: () => {}, isOver: false }),
  closestCenter: () => [],
  pointerWithin: () => [],
}));
vi.mock("@dnd-kit/sortable", () => ({
  SortableContext: ({ children }: { children: ReactNode }) => createElement("div", null, children),
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => {},
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
  verticalListSortingStrategy: {},
  rectSortingStrategy: {},
  arrayMove: <T,>(a: T[]) => a,
}));

const { Route } = await import("@/routes/_authenticated/routes");
const RoutesPage = (Route as unknown as { options: { component: () => ReactNode } }).options
  .component;

const ANA = { id: "staff-ana", display_name: "Ana Field", is_field_tech: true, runs_routes: true };
const BO = { id: "staff-bo", display_name: "Bo Route", is_field_tech: true, runs_routes: true };

function visit() {
  return {
    id: "visit-1",
    scheduled_on: TODAY,
    status: "scheduled",
    assigned_staff_id: ANA.id,
    sequence: 1,
    subscription_id: "sub-1",
    clients: { display_name: "Pepper Household" },
    properties: { address_line1: "1 Elm St", lat: 42.3, lng: -83.0 },
  };
}

let root: Root | null = null;
let host: HTMLElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  for (const f of [listVisitsForDay, listStaff, reassignVisit, reorderRoute]) f.mockReset();
  listStaff.mockResolvedValue({ staff: [ANA, BO] });
  reorderRoute.mockResolvedValue({});
  dnd.onDragEnd = undefined;
  localStorage.clear();
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
});

async function settle() {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function render(): Promise<QueryClient> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client: qc }, createElement(RoutesPage)));
  });
  await settle();
  return qc;
}

const text = () => host.textContent ?? "";

/** The staff id of the lane that draws the card with this client name. */
function laneOf(name: string): string | null {
  for (const lane of host.querySelectorAll<HTMLElement>("[data-lane-header]")) {
    const column = lane.parentElement as HTMLElement;
    if ((column.textContent ?? "").includes(name)) {
      return lane.querySelector("[data-lane-title]")?.textContent ?? null;
    }
  }
  return null;
}

/** A button anywhere in the document (the warning renders in a portal). */
function button(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === label,
  );
}

describe("a Schedule refresh that failed after a good load (#1323 a)", () => {
  it("keeps the last real day on screen", async () => {
    listVisitsForDay.mockResolvedValueOnce({ visits: [visit()] });
    const qc = await render();
    expect(text()).toContain("Pepper Household");

    listVisitsForDay.mockRejectedValue(new Error("Failed to fetch"));
    await act(async () => {
      await qc.refetchQueries({ queryKey: ["visits"] });
    });
    await settle();

    // The refresh really went out and really failed.
    expect(listVisitsForDay.mock.calls.length).toBeGreaterThanOrEqual(2);
    const day = qc
      .getQueryCache()
      .findAll({ queryKey: ["visits"] })
      .find((q) => (q.state.data as { visits?: unknown[] } | undefined)?.visits?.length);
    expect(day?.state.status).toBe("error");

    expect(text()).toContain("Pepper Household");
    expect(laneOf("Pepper Household")).toBe(ANA.display_name);
    expect(text()).not.toContain("Couldn't load this day.");
    expect(text()).not.toMatch(/No visits/);
  });
});

describe("Cancel on the dog-cap warning after a drag between lanes (#1323 b)", () => {
  it("puts the card back in the lane it came from and saves nothing", async () => {
    listVisitsForDay.mockResolvedValueOnce({ visits: [visit()] });
    await render();
    expect(laneOf("Pepper Household")).toBe(ANA.display_name);

    reassignVisit.mockResolvedValue({
      overCap: { dogs: 5, cap: 4, walker: BO.display_name, walkGroupId: null, staffId: BO.id },
    });
    // The refetch after Cancel fails too, so the board can only be rebuilt
    // from the query data the drag must have left alone.
    listVisitsForDay.mockRejectedValue(new Error("Failed to fetch"));
    expect(dnd.onDragEnd).toBeTypeOf("function");

    let drag: Promise<unknown> = Promise.resolve();
    await act(async () => {
      drag = Promise.resolve(dnd.onDragEnd!({ active: { id: "visit-1" }, over: { id: BO.id } }));
    });
    await settle();

    // The warning is up and the card sits, for now, in the lane it was dropped on.
    expect(document.body.textContent).toContain("This walk will have 5 dogs; the cap is 4.");
    expect(laneOf("Pepper Household")).toBe(BO.display_name);
    const cancel = button("Cancel");
    expect(cancel).toBeTruthy();

    await act(async () => {
      cancel!.click();
    });
    await act(async () => {
      await drag;
    });
    await settle();

    expect(document.body.textContent).not.toContain("This walk will have 5 dogs");
    expect(laneOf("Pepper Household")).toBe(ANA.display_name);
    // Cancel sends nothing: one refused attempt, no acknowledged retry.
    expect(reassignVisit).toHaveBeenCalledTimes(1);
    expect(reassignVisit.mock.calls[0][0]).toMatchObject({
      data: { visitId: "visit-1", staffId: BO.id, overCapAcknowledged: false },
    });
  });
});
