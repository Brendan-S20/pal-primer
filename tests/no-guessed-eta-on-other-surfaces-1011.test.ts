/* eslint-disable @typescript-eslint/no-explicit-any -- an in-memory stand-in for PostgREST */
// No guessed arrival time outside the board either (#1011-2).
//
// The portal, "on my way", the tracking page, the calendar feed, the lock
// screen and My Day each stated the planner's ETA for an unbooked visit even
// when it was measured from nowhere. Each is driven here against an in-memory
// database, with and without a start point. Running-late alerts are in
// a-truck-that-never-moved and nothing-in-the-field-told-anyone.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { orgLocalTime, orgToday } from "@/lib/org-day";

type Row = Record<string, any>;
const h = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  rpc: {} as Record<string, unknown>,
  fail: new Set<string>(),
  reads: [] as string[],
  emails: [] as Array<Record<string, any>>,
}));

const db = vi.hoisted(() => {
  const query = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let head = false;
    let one = false;
    let span: [number, number] | null = null;
    const run = () => {
      h.reads.push(table);
      if (h.fail.has(table)) return { data: null, count: null, error: { message: "boom" } };
      let found = (h.tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      if (span) found = found.slice(span[0], span[1] + 1);
      if (head) return { data: null, count: found.length, error: null };
      return { data: one ? (found[0] ?? null) : found, error: null };
    };
    const b: any = {
      select: (_c?: string, o?: { head?: boolean }) => ((head = !!o?.head), b),
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), b),
      in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), b),
      not: (k: string) => (filters.push((r) => r[k] != null), b),
      is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), b),
      gte: (k: string, v: any) => (filters.push((r) => r[k] >= v), b),
      lte: (k: string, v: any) => (filters.push((r) => r[k] <= v), b),
      lt: (k: string, v: any) => (filters.push((r) => r[k] < v), b),
      neq: (k: string, v: unknown) => (filters.push((r) => r[k] !== v), b),
      or: () => b,
      order: () => b,
      limit: () => b,
      range: (a: number, z: number) => ((span = [a, z]), b),
      update: () => b,
      insert: () => b,
      single: () => ((one = true), b),
      maybeSingle: () => ((one = true), b),
      then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
    };
    return b;
  };
  return {
    from: query,
    rpc: async (name: string) => ({ data: h.rpc[name] ?? null, error: null }),
  };
});

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate: (d: unknown) => unknown = (d) => d;
    const b: any = {
      middleware: () => b,
      inputValidator: (v: (d: unknown) => unknown) => ((validate = v), b),
      handler:
        (fn: (ctx: { data: unknown; context: unknown }) => unknown) =>
        (opts: { data?: unknown } = {}) =>
          fn({ data: validate(opts.data), context: { supabase: db, userId: "user-1" } }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: db }));
vi.mock("@/lib/portal-auth.server", () => ({
  requirePortalSession: async () => ({
    clientId: "client-1",
    organizationId: "org-1",
    preview: false,
  }),
}));
// Nothing leaves: texting is off, and the email queue only records.
vi.mock("@/lib/twilio-credentials.server", () => ({
  endCustomerSmsSender: async () => null,
  orgCanTextClients: async () => false,
}));
vi.mock("@/lib/twilio.server", () => ({
  sendTwilioSms: async () => {
    throw new Error("no text may be sent");
  },
}));
vi.mock("@/lib/email/enqueue.server", () => ({
  enqueueAppEmail: async (p: Row) => (h.emails.push(p), { ok: true }),
}));

const { sendOnMyWay } = await import("@/lib/on-my-way.server");
const { portalListUpcomingVisits } = await import("@/lib/portal.functions");
const { getPublicTracking } = await import("@/lib/live-tracking.functions");
const { Route: CalendarRoute } = await import("@/routes/api/public/calendar.$token");
const { routeActivityStateFor } = await import("@/lib/push-liveactivity.server");
const { getMyDay, getMyUpcomingDays } = await import("@/lib/my-day.functions");
const { statableWindow, withoutUnbookedEtas } = await import("@/lib/start-point-eta");

const TZ = "America/Chicago";
const TODAY = orgToday(TZ);
const TOKEN = "11111111-1111-4111-8111-111111111111";
const inHours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
// The planner's guess, a few hours out so "on my way" would still say it.
const GUESS = { eta_start: inHours(2), eta_end: inHours(3) };
const clock = (iso: string | null) => (iso ? orgLocalTime(iso, TZ, "en-US") : null);

const visitRow = (id: string, extra: Row = {}): Row => ({
  id,
  organization_id: "org-1",
  client_id: "client-1",
  assigned_staff_id: "staff-1",
  tracking_token: TOKEN,
  status: "scheduled",
  scheduled_on: TODAY,
  sequence: 1,
  start_time: null,
  duration_min: 60,
  ...GUESS,
  on_my_way_sent_at: null,
  clients: { display_name: "Jane", primary_phone: null, sms_opt_out: false, comms_paused: false },
  properties: {
    street: "412 Elm St",
    city: "Austin",
    visit_contact_name: null,
    visit_contact_phone: null,
    visit_contact_email: null,
    earliest_service_time: null,
    latest_service_time: null,
  },
  ...extra,
});

/** One business with nowhere for a day to start from, one unbooked visit. */
beforeEach(() => {
  h.reads = [];
  h.emails = [];
  h.fail = new Set();
  h.rpc = {};
  h.tables = {
    organizations: [
      {
        id: "org-1",
        name: "Acme Scoop",
        timezone: TZ,
        latitude: null,
        longitude: null,
        live_tracking_enabled: false,
        notify_sms_on_my_way: false,
        notify_email_on_my_way: true,
      },
    ],
    staff: [
      {
        id: "staff-1",
        user_id: "user-1",
        organization_id: "org-1",
        display_name: "Sam Rivera",
        role: "tech",
        active: true,
        start_latitude: null,
        start_longitude: null,
      },
    ],
    waste_disposal_facilities: [],
    calendar_feeds: [{ organization_id: "org-1", token_hash: undefined }],
    visits: [visitRow("v1")],
  };
});

const setStartPoint = () =>
  Object.assign(h.tables.organizations[0], { latitude: 42.33, longitude: -83.04 });
const book = () => Object.assign(h.tables.visits[0], { start_time: "09:00:00" });

describe("the rule", () => {
  const row = { scheduled_on: "2026-09-29", start_time: null, duration_min: 60, ...GUESS };

  it("keeps the planner's window only with a start point, and a booked window without", () => {
    expect(statableWindow(true, row, TZ)).toEqual(GUESS);
    expect(statableWindow(false, row, TZ)).toEqual({ eta_start: null, eta_end: null });
    const booked = statableWindow(false, { ...row, start_time: "09:00:00" }, TZ);
    expect([clock(booked.eta_start), clock(booked.eta_end)]).toEqual(["9:00 AM", "10:00 AM"]);
  });

  it("leaves booked rows to readers that already prefer the booked start", () => {
    const booked = { ...row, start_time: "09:00:00" };
    const out = withoutUnbookedEtas(false, [row, booked]);
    expect(out[0]).toMatchObject({ eta_start: null, eta_end: null });
    expect(out[1]).toBe(booked);
  });
});

describe("the customer portal", () => {
  const list = async () => {
    h.rpc.portal_list_upcoming_visits = [{ visit_id: "v1", scheduled_on: TODAY, ...GUESS }];
    h.rpc.portal_visit_change_terms = [];
    return (await portalListUpcomingVisits({ data: { token: TOKEN } } as any)) as Row[];
  };

  it("states no arrival time for an unbooked visit with no start point", async () => {
    expect((await list())[0]).toMatchObject({ eta_start: null, eta_end: null });
  });

  it("states the booked window", async () => {
    book();
    const [v] = await list();
    expect([clock(v.eta_start), clock(v.eta_end)]).toEqual(["9:00 AM", "10:00 AM"]);
  });

  it("keeps the estimate once there is a start point", async () => {
    setStartPoint();
    expect((await list())[0]).toMatchObject(GUESS);
  });

  it("leaves the estimate out when the start point cannot be read", async () => {
    setStartPoint();
    h.fail.add("staff");
    expect((await list())[0]).toMatchObject({ eta_start: null, eta_end: null });
  });
});

describe("on my way", () => {
  const send = async () => {
    await sendOnMyWay({ supabase: db as any, userId: "user-1", visitId: "v1", trigger: "button" });
    return h.emails[0].templateData.eta as string | null | undefined;
  };

  it("names no time for an unbooked visit with no start point", async () => {
    expect((await send()) ?? null).toBeNull();
  });

  it("names the estimate with a start point", async () => {
    setStartPoint();
    expect(await send()).toContain(clock(GUESS.eta_end)!);
  });

  it("never names the planner's time for a booked visit with no start point", async () => {
    book();
    expect((await send()) ?? "").not.toContain(clock(GUESS.eta_end)!);
  });
});

describe("the tracking page", () => {
  const view = async () => {
    h.rpc.public_visit_tracking = { status: "en_route", timezone: TZ, ...GUESS };
    return (await getPublicTracking({ data: { token: TOKEN } } as any)) as Row;
  };

  it("shows no Arriving line for an unbooked visit with no start point", async () => {
    expect((await view()).eta).toBeNull();
  });

  it("shows it with a start point", async () => {
    setStartPoint();
    expect((await view()).eta).toContain(clock(GUESS.eta_end)!);
  });

  it("shows none when the visit cannot be read", async () => {
    setStartPoint();
    h.fail.add("visits");
    expect((await view()).eta).toBeNull();
  });
});

describe("the calendar feed", () => {
  const get = async () => {
    const { hashFeedToken } = await import("@/lib/calendar-feed.server");
    const token = "a".repeat(43);
    h.tables.calendar_feeds[0].token_hash = hashFeedToken(token);
    h.rpc.calendar_feed_events = {
      scope: "mine",
      org_name: "Acme Scoop",
      timezone: TZ,
      holder_name: "Sam",
      from: TODAY,
      through: TODAY,
      events: [{ id: "v1", scheduled_on: TODAY, status: "scheduled", ...GUESS }],
    };
    const handler = (CalendarRoute.options as any).server.handlers.GET;
    return (await handler({ params: { token } })) as Response;
  };

  it("makes an unbooked visit with no start point an all-day event", async () => {
    const ics = await (await get()).text();
    expect(ics).toContain("DTSTART;VALUE=DATE:");
    expect(ics).not.toMatch(/DTSTART:\d{8}T/);
  });

  it("times a booked visit at its booked start", async () => {
    book();
    Object.assign(h.tables.visits[0], { scheduled_on: TODAY });
    const ics = await (await get()).text();
    const { zonedTimeToUtc } = await import("@/lib/route-window");
    const stamp = zonedTimeToUtc(TODAY, "09:00", TZ)
      .toISOString()
      .replace(/[-:]|\.\d{3}/g, "");
    expect(ics).toContain(`DTSTART:${stamp}`);
  });

  it("keeps the timed event with a start point", async () => {
    setStartPoint();
    expect(await (await get()).text()).toMatch(/DTSTART:\d{8}T/);
  });

  it("answers 503 when the check fails, so the calendar keeps its copy", async () => {
    h.fail.add("staff");
    expect((await get()).status).toBe(503);
  });
});

describe("the lock screen (Live Activity)", () => {
  const state = async () =>
    JSON.stringify(await routeActivityStateFor("user-1", "org-1", TODAY, "en"));
  const guessed = () => clock(GUESS.eta_start)!.replace(/\s?[AP]M$/, "");

  it("carries no estimated time with no start point", async () => {
    const without = await state();
    expect(without).toContain("412 Elm St");
    expect(without).not.toContain(guessed());
  });

  it("carries it with a start point", async () => {
    setStartPoint();
    expect(await state()).toContain(guessed());
  });
});

describe("My Day", () => {
  const day = async () => ((await getMyDay({ data: { day: TODAY } } as any)) as any).visits[0];
  const upcoming = async () => ((await getMyUpcomingDays({ data: {} } as any)) as any).days[0];

  it("sends the card no estimate with no start point", async () => {
    expect(await day()).toMatchObject({ id: "v1", eta_start: null, eta_end: null });
    expect(await upcoming()).toMatchObject({ stops: 1, firstEta: null, lastEta: null });
  });

  it("sends it with a start point", async () => {
    setStartPoint();
    expect(await day()).toMatchObject(GUESS);
    expect(await upcoming()).toMatchObject({ firstEta: GUESS.eta_start, lastEta: GUESS.eta_end });
  });

  it("keeps the booked time in the upcoming days", async () => {
    book();
    expect(clock((await upcoming()).firstEta)).toBe("9:00 AM");
  });

  it("counts a technician's own start address as a start point", async () => {
    Object.assign(h.tables.staff[0], { start_latitude: 42.3, start_longitude: -83 });
    expect(await day()).toMatchObject(GUESS);
  });

  it("asks nothing extra when no row has an estimate to drop", async () => {
    Object.assign(h.tables.visits[0], { eta_start: null, eta_end: null });
    await day();
    expect(h.reads).not.toContain("waste_disposal_facilities");
  });
});
