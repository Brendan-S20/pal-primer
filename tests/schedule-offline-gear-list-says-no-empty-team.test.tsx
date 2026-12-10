// @vitest-environment happy-dom
//
// Schedule offline, the board's gear list (Rigel's note on #1339).
//
// Offline the staff list is not stored, so the lanes are drawn from the saved
// visits (lanes-from-visits.ts). A saved day with no assigned stops therefore
// has no lanes, and the gear list's "Who runs routes" said "Nobody on the team
// yet. Invite someone." That is a claim about the team the device cannot
// make: everyone without a stop is simply not in the copy. Offline the list
// draws nothing; online with a truly empty team it still says so.
//
// Against fe3a8d6e (#1339's head) the first test fails: the line is shown.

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
vi.mock("@/components/ui/popover", () => ({
  Popover: ({ children }: { children: ReactNode }) => createElement("div", null, children),
  PopoverTrigger: ({ children }: { children: ReactNode }) => createElement("div", null, children),
  PopoverContent: ({ children }: { children: ReactNode }) => createElement("div", null, children),
}));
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

import "@/lib/i18n";
import { readCacheStorageKey } from "@/lib/offline/read-cache-policy";
import { clearPersistedReadCaches, ensureReadCachePersistence } from "@/lib/offline/read-cache";

const USER = "11111111-1111-4111-8111-111111111111";
const HOUR = 60 * 60_000;

/** A saved day whose only stop is not yet given to anyone. */
function unassignedVisit() {
  return {
    id: "visit-1",
    scheduled_on: TODAY,
    status: "scheduled",
    assigned_staff_id: null,
    sequence: 1,
    subscription_id: "sub-1",
    clients: { display_name: "Pepper Household" },
    properties: { street: "1 Elm St", latitude: 42.3, longitude: -83.0 },
    staff: null,
  };
}

/** One session on this device that loaded a day with one unassigned stop. */
function firstSession() {
  const qc = new QueryClient();
  qc.setQueryData(
    ["visits", TODAY, TODAY],
    { visits: [unassignedVisit()] },
    { updatedAt: Date.now() - 3 * HOUR },
  );
  ensureReadCachePersistence(qc, USER);
  ensureReadCachePersistence(new QueryClient(), null);
  return localStorage.getItem(readCacheStorageKey(USER)) ?? "";
}

let root: Root | null = null;
let host: HTMLElement;
let onLine: PropertyDescriptor | undefined;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  for (const f of [listVisitsForDay, listStaff, reassignVisit, reorderRoute]) f.mockReset();
  ensureReadCachePersistence(new QueryClient(), null);
  localStorage.clear();
  onLine = Object.getOwnPropertyDescriptor(navigator, "onLine");
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
  clearPersistedReadCaches();
  if (onLine) Object.defineProperty(navigator, "onLine", onLine);
  else delete (navigator as { onLine?: boolean }).onLine;
});

async function settle() {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function draw(qc: QueryClient) {
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client: qc }, createElement(RoutesPage)));
  });
  await settle();
}

const crew = () => host.querySelector('[data-testid="schedule-crew"]')?.textContent ?? "";

describe("Schedule gear list when the lanes came from the saved copy", () => {
  it("does not say nobody is on the team offline", async () => {
    expect(firstSession()).toContain("Pepper Household");

    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    listVisitsForDay.mockRejectedValue(new TypeError("Failed to fetch"));
    listStaff.mockRejectedValue(new TypeError("Failed to fetch"));

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ensureReadCachePersistence(qc, USER);
    await draw(qc);

    // The saved day is the one on screen, and the crew panel is there.
    expect(host.textContent).toContain("Pepper Household");
    expect(crew()).toContain("Who runs routes");
    expect(crew()).not.toContain("Nobody on the team yet");
  });

  it("still says so online when the team really is empty", async () => {
    listVisitsForDay.mockResolvedValue({ visits: [unassignedVisit()] });
    listStaff.mockResolvedValue({ staff: [] });

    await draw(new QueryClient({ defaultOptions: { queries: { retry: false } } }));

    expect(host.textContent).toContain("Pepper Household");
    expect(crew()).toContain("Nobody on the team yet");
  });
});
