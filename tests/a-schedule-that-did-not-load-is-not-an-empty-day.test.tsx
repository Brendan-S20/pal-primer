// @vitest-environment happy-dom
//
// The Schedule (/routes) page, driven through its real component.
//
// #1311: the visits query had no failed or loading branch. A load that failed
// (or, offline, one that could never succeed) was folded into an empty list,
// so the map said "No visits today.", the board drew empty lanes and the
// phone list said "No visits scheduled for this day." A dispatcher reads that
// as "the crew has nothing booked". It must say "Couldn't load this day." with
// Retry, draw no empty copy until a load succeeds, and Retry must draw the day.
//
// #1312: a card dragged to another tech's lane changed the visit object inside
// the query data. When the reassign failed and the refetch failed too, the
// board was rebuilt from that changed object and the card stayed in the lane
// it never reached. It must go back to the lane it came from.
//
// Against 580dddf9 both blocks fail at their first assertion.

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

async function render() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client: qc }, createElement(RoutesPage)));
  });
  await settle();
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

describe("a Schedule load that failed (#1311)", () => {
  it("says it could not load the day, not that the day is empty, and Retry draws it", async () => {
    listVisitsForDay.mockRejectedValueOnce(new Error("Failed to fetch"));
    listVisitsForDay.mockResolvedValue({ visits: [visit()] });
    await render();

    expect(text()).not.toMatch(/No visits/);
    expect(text()).toContain("Couldn't load this day.");

    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent === "Retry");
    expect(retry).toBeTruthy();
    await act(async () => {
      retry!.click();
    });
    await settle();

    expect(text()).not.toContain("Couldn't load this day.");
    expect(text()).toContain("Pepper Household");
  });

  it("draws no empty-day copy while the first load is still on its way", async () => {
    listVisitsForDay.mockReturnValue(new Promise(() => {}));
    await render();

    expect(text()).not.toMatch(/No visits/);
    expect(text()).not.toContain("Couldn't load this day.");
  });

  it("still says the day is empty when it really is", async () => {
    listVisitsForDay.mockResolvedValue({ visits: [] });
    await render();

    expect(text()).toMatch(/No visits/);
    expect(text()).not.toContain("Couldn't load this day.");
  });
});

describe("a drag between lanes that failed, with a refetch that failed too (#1312)", () => {
  it("puts the card back in the lane it came from", async () => {
    listVisitsForDay.mockResolvedValueOnce({ visits: [visit()] });
    await render();
    expect(laneOf("Pepper Household")).toBe(ANA.display_name);

    reassignVisit.mockRejectedValue(new Error("Failed to fetch"));
    listVisitsForDay.mockRejectedValue(new Error("Failed to fetch"));
    expect(dnd.onDragEnd).toBeTypeOf("function");
    await act(async () => {
      await dnd.onDragEnd!({ active: { id: "visit-1" }, over: { id: BO.id } });
    });
    await settle();

    expect(reassignVisit).toHaveBeenCalled();
    expect(laneOf("Pepper Household")).toBe(ANA.display_name);
  });
});
