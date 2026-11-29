// @vitest-environment happy-dom
//
// #1011: starting a visit while off the clock gave no hint. My Day's "You're
// off the clock" banner is at the top of today's list, so a tech starting a
// stop further down does not see it, and another day does not draw it. The
// message that says the visit started now offers Clock in. Nothing clocks
// anyone in until it is pressed.
//
// The real route component, with the day and the clock seeded into the query
// cache and the server calls stubbed.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DAY = "2026-10-06";

const h = vi.hoisted(() => ({
  clockIn: vi.fn(async () => ({ id: "t-1" })),
  start: vi.fn(async (): Promise<{ queued: boolean; result?: unknown }> => ({ queued: false })),
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    success: h.success,
    warning: h.warning,
    error: h.error,
    info: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
  }),
}));
vi.mock("@/lib/time-clock.functions", () => ({
  getMyClock: vi.fn(() => new Promise(() => {})),
  clockIn: h.clockIn,
  clockOut: vi.fn(),
}));
vi.mock("@/lib/offline/useOfflineVisitActions", () => ({
  useOfflineVisitActions: () => ({
    start: h.start,
    complete: vi.fn(),
    skip: vi.fn(),
    uploadPhoto: vi.fn(),
  }),
}));
vi.mock("@tanstack/react-start", () => ({
  createServerOnlyFn: (fn: unknown) => fn,
  useServerFn: (f: unknown) => f,
  createServerFn: () => {
    const chain: any = () => chain;
    chain.validator = () => chain;
    chain.inputValidator = () => chain;
    chain.middleware = () => chain;
    chain.handler = () => chain;
    return chain;
  },
  createMiddleware: () => {
    const chain: any = {};
    chain.server = () => chain;
    chain.client = () => chain;
    chain.middleware = () => chain;
    return chain;
  },
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opts: Record<string, unknown>) => ({
    options: opts,
    useSearch: () => ({}),
    useNavigate: () => () => {},
  }),
  Link: ({ children, to, ...rest }: { children?: ReactNode; to?: string }) =>
    createElement("a", { href: to, ...rest }, children),
  useNavigate: () => () => {},
  useRouterState: () => ({ location: { pathname: "/my-day" } }),
}));
vi.mock("@/hooks/useOrgToday", () => ({
  useOrgToday: () => DAY,
  useOrgTimezone: () => "America/Chicago",
}));
vi.mock("@/hooks/useMyRole", () => ({
  useMyRole: () => ({ role: "tech", orgId: "org-1", loading: false }),
  usePermissions: () => ({ can: () => false }),
  canAccess: () => true,
}));
vi.mock("@/components/ui/sidebar", () => ({
  useSidebar: () => ({ docksFrom: "lg-mouse", isMobile: true, state: "expanded" }),
}));

import "@/lib/i18n";
import { Route } from "@/routes/_authenticated/my-day";

/** One stop of each kind a technician's morning holds: a residential stop
 *  with dogs, hazards, a gate code and a balance due, and one in progress. */
function myDay() {
  const property = (over: Record<string, unknown>) => ({
    id: "p-" + Math.random().toString(36).slice(2, 8),
    street: "1418 W Wolfram St",
    city: "Chicago",
    postal_code: "60657",
    lat: 41.93,
    lng: -87.66,
    account_type: "residential",
    has_units: false,
    gate_code: "*5521#",
    lock_box_code: null,
    key_location: "Under the planter by the side gate.",
    yard_size: "medium",
    invisible_fence: true,
    escape_risk: true,
    dog_in_yard_during_service: false,
    aggressive_dog: true,
    bees_wasps: false,
    sharp_objects: false,
    slippery_surfaces: false,
    do_not_enter_if_dog_out: false,
    hazard_notes: "Loose paving slab by the back step.",
    dogs: [
      { name: "Bartholomew", temperament: "friendly" },
      { name: "Tank", temperament: "aggressive" },
    ],
    boundary: null,
    boundary_area_sqm: null,
    waste_stations: [],
    ...over,
  });
  const visit = (i: number, status: string, over: Record<string, unknown> = {}) => ({
    id: `v-${i}`,
    organization_id: "org-1",
    assigned_staff_id: "s-1",
    sequence: i,
    status,
    scheduled_on: DAY,
    eta_start: `${DAY}T14:15:00Z`,
    eta_end: `${DAY}T14:45:00Z`,
    earliest_time: null,
    latest_time: null,
    started_at: status === "in_progress" ? new Date(Date.now() - 22 * 60_000).toISOString() : null,
    completed_at: null,
    skipped_at: null,
    skip_reason: null,
    skip_reason_code: null,
    gate_reply: null,
    gate_reply_at: null,
    notes: null,
    visit_photos: [],
    zones: { name: "Lakeview East" },
    clients: {
      display_name: "Anastasia Vandermolen-Whitaker",
      primary_phone: "+1 (312) 555-0142",
      dna_compliance_enabled: false,
    },
    stop_facts: {
      dogCount: 2,
      autopay: false,
      cardOnFile: false,
      paysCashCheck: true,
      openBalanceCents: 5750,
      awaitingCents: 0,
    },
    properties: property({}),
    ...over,
  });
  return {
    staff: { id: "s-1", display_name: "Jordan Tech", organization_id: "org-1" },
    previewing: false,
    visits: [
      visit(1, "completed", { completed_at: `${DAY}T13:40:00Z` }),
      visit(2, "in_progress"),
      visit(3, "scheduled", {
        properties: property({ street: "2201 N Clybourn Ave", dogs: [], hazard_notes: null }),
        clients: {
          display_name: "Northbrook Homeowners Association #4471",
          primary_phone: null,
          dna_compliance_enabled: false,
        },
      }),
      // Skipped, with the office-facing reason and the tech's own words.
      visit(4, "skipped", {
        skipped_at: `${DAY}T15:05:00Z`,
        skip_reason_code: "gate_locked",
        skip_reason: "Padlock on the side gate.",
      }),
    ],
  };
}

const clockCopy = (state: "off" | "on" | "no-staff") => ({
  staff: state === "no-staff" ? null : { id: "s-1", display_name: "Jordan Tech" },
  timezone: "America/Chicago",
  today: DAY,
  entries:
    state === "on"
      ? [
          {
            id: "e-1",
            staff_id: "s-1",
            clock_in: new Date(Date.now() - 3600_000).toISOString(),
            clock_out: null,
            clock_in_source: "tech_live",
            clock_out_source: null,
          },
        ]
      : [],
  visitsCompletedToday: 0,
});

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  vi.clearAllMocks();
});

const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });

/** My Day with one scheduled stop, and its Start button pressed. */
async function startAVisit(clock: "off" | "on" | "no-staff" | "not-loaded") {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const day = myDay();
  qc.setQueryData(["my-day", DAY, ""], {
    ...day,
    visits: day.visits.filter((v) => v.status === "scheduled"),
  });
  if (clock !== "not-loaded") qc.setQueryData(["my-day", "clock"], clockCopy(clock));
  const MyDay = (Route as unknown as { options: { component: () => ReactNode } }).options.component;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client: qc }, createElement(MyDay)));
  });
  await flush();
  const start = [...host.querySelectorAll<HTMLButtonElement>("ol > li button")].find(
    (b) => b.textContent?.trim() === "Start",
  );
  expect(
    start,
    [...host.querySelectorAll("button")].map((b) => b.textContent).join(" | "),
  ).toBeTruthy();
  await act(async () => {
    start!.click();
  });
  await flush();
  expect(h.start).toHaveBeenCalledTimes(1);
}

describe("Start while off the clock", () => {
  it("offers Clock in on the started message, and clocks in only when pressed", async () => {
    await startAVisit("off");
    expect(h.success).toHaveBeenCalledTimes(1);
    const [message, options] = h.success.mock.calls[0];
    expect(message).toBe("Started");
    expect(options?.description).toBe("You're off the clock");
    expect(options?.action.label).toBe("Clock in");
    // No automatic clock-in.
    expect(h.clockIn).not.toHaveBeenCalled();
    await act(async () => {
      options.action.onClick();
    });
    await flush();
    expect(h.clockIn).toHaveBeenCalledTimes(1);
  });

  it("offers it on a Start queued with no signal", async () => {
    h.start.mockResolvedValueOnce({ queued: true });
    await startAVisit("off");
    expect(h.success.mock.calls[0][1]?.action.label).toBe("Clock in");
  });

  it("puts it on the vaccine warning itself, not on a second message over it", async () => {
    h.start.mockResolvedValueOnce({
      queued: false,
      result: { vaccineWarnings: [{ dog_name: "Tank", vaccine_name: "Rabies" }] },
    });
    await startAVisit("off");
    expect(h.warning).toHaveBeenCalledTimes(1);
    expect(h.warning.mock.calls[0][1]?.action.label).toBe("Clock in");
    expect(h.success).not.toHaveBeenCalled();
  });

  it.each(["on", "no-staff", "not-loaded"] as const)(
    "offers nothing when the clock is %s",
    async (state) => {
      await startAVisit(state);
      expect(h.success).toHaveBeenCalledTimes(1);
      expect(h.success.mock.calls[0][1]).toBeUndefined();
      expect(h.clockIn).not.toHaveBeenCalled();
    },
  );
});
