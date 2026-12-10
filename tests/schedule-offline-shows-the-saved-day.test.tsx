// @vitest-environment happy-dom
//
// The Schedule (/routes) page, offline, after a launch (#1338).
//
// `visits` was not on the read-cache allowlist (read-cache-policy.ts), so the
// device kept no copy of the board. A dispatcher who loaded the day, lost
// signal and reopened the app got "Couldn't load this day." (#1311) instead of
// the day they had already seen. My schedule has kept its copy since #536.
//
// Here the day goes through the real store: written by one session, read back
// by the next, then the real page is drawn with every request failing. It must
// show the saved day, in its techs' lanes, with My schedule's "Offline: saved
// copy" note — and store nothing beyond the board's own visits, and keep
// nothing past sign-out.
//
// Against 0fa64172 (#1323's head) the store holds no visits, so each test
// fails at its first assertion about what was stored.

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

import "@/lib/i18n";
import {
  READ_CACHE_KEY_PREFIX,
  isPersistableQueryKey,
  readCacheStorageKey,
} from "@/lib/offline/read-cache-policy";
import { clearPersistedReadCaches, ensureReadCachePersistence } from "@/lib/offline/read-cache";

const USER = "11111111-1111-4111-8111-111111111111";
const HOUR = 60 * 60_000;
const ANA = { id: "staff-ana", display_name: "Ana Field", is_field_tech: true, runs_routes: true };

function visit() {
  return {
    id: "visit-1",
    scheduled_on: TODAY,
    status: "scheduled",
    assigned_staff_id: ANA.id,
    sequence: 1,
    subscription_id: "sub-1",
    clients: { display_name: "Pepper Household" },
    properties: { street: "1 Elm St", latitude: 42.3, longitude: -83.0 },
    staff: { display_name: ANA.display_name },
  };
}

/** The app closing: the store module lets go of the signed-in user, so the
 *  next session restores from the device instead of carrying on in memory. */
function relaunch() {
  ensureReadCachePersistence(new QueryClient(), null);
}

/** One session on this device: the board's day loaded, plus the two other
 *  "visits"-rooted queries the page runs, which are not part of the copy. */
function firstSession() {
  const qc = new QueryClient();
  qc.setQueryData(
    ["visits", TODAY, TODAY],
    { visits: [visit()] },
    { updatedAt: Date.now() - 3 * HOUR },
  );
  qc.setQueryData(["visits", "walk-groups", TODAY], { groups: [{ name: "WALKGROUP-MARKER" }] });
  qc.setQueryData(["visits", TODAY, "over-dog-cap"], { walks: [{ id: "DOGCAP-MARKER" }] });
  ensureReadCachePersistence(qc, USER);
  relaunch();
  return localStorage.getItem(readCacheStorageKey(USER)) ?? "";
}

let root: Root | null = null;
let host: HTMLElement;
let onLine: PropertyDescriptor | undefined;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  for (const f of [listVisitsForDay, listStaff, reassignVisit, reorderRoute]) f.mockReset();
  relaunch();
  localStorage.clear();
  onLine = Object.getOwnPropertyDescriptor(navigator, "onLine");
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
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

const text = () => host.textContent ?? "";

describe("Schedule offline after a relaunch", () => {
  it("stores the board's day and nothing else under visits", () => {
    const written = firstSession();
    expect(written).toContain("Pepper Household");
    expect(written).not.toContain("WALKGROUP-MARKER");
    expect(written).not.toContain("DOGCAP-MARKER");

    expect(isPersistableQueryKey(["visits", TODAY, "2026-12-16"])).toBe(true);
    for (const key of [
      ["visits"],
      ["visits", TODAY],
      ["visits", "walk-groups", TODAY],
      ["visits", TODAY, "over-dog-cap"],
      ["visits", TODAY, TODAY, "extra"],
      ["visits", { day: TODAY }, TODAY],
    ]) {
      expect(isPersistableQueryKey(key), JSON.stringify(key)).toBe(false);
    }
  });

  it("shows the saved day in its tech's lane, says it is a saved copy, and not that it could not load", async () => {
    expect(firstSession()).toContain("Pepper Household");

    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    listVisitsForDay.mockRejectedValue(new TypeError("Failed to fetch"));
    listStaff.mockRejectedValue(new TypeError("Failed to fetch"));

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ensureReadCachePersistence(qc, USER);
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(QueryClientProvider, { client: qc }, createElement(RoutesPage)));
    });
    await settle();

    expect(text()).not.toContain("Couldn't load this day.");
    expect(text()).toContain("Pepper Household");
    expect(text()).toContain("Offline: saved copy, 3 hr ago");
    // The lane comes from the visit itself: the staff list is not stored.
    const lanes = [...host.querySelectorAll("[data-lane-title]")].map((n) => n.textContent);
    expect(lanes).toContain(ANA.display_name);
  });

  it("keeps no copy past sign-out", () => {
    expect(firstSession()).toContain("Pepper Household");
    clearPersistedReadCaches();
    const left = Object.keys(localStorage).filter((k) => k.startsWith(READ_CACHE_KEY_PREFIX));
    expect(left).toEqual([]);
  });
});
