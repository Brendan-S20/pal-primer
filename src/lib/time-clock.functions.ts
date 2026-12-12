// The time clock's server functions: the tech's two taps, the tech's own
// "how long have I been on", and the office's week.
//
// Every write goes through the SQL functions in
// 20260928100000_nobody-was-on-the-clock.sql, which own the rules (one open
// shift per person, the offline tap time believed within seven days, no
// overlapping shifts, manage_users for corrections). Nothing here writes the
// table; the API role cannot. These validate the input's shape and pass it on.
//
// Day arithmetic is in src/lib/time-clock.ts, which is pure and tested. What
// is fetched here is bounded by the ORG's midnights, not the server's.

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requirePermission } from "@/lib/authz.server";
import { DEFAULT_ORG_TIMEZONE, orgToday } from "@/lib/org-day";
import {
  addDays,
  mondayOf,
  orgMidnight,
  type ClockEntry,
  type ReceivedTip,
} from "@/lib/time-clock";
import { writeRefused, readRefused } from "@/lib/error-tag";

const ENTRY_COLUMNS =
  "id, staff_id, clock_in, clock_out, clock_in_source, clock_out_source, note, edited_at";

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected a date (YYYY-MM-DD)");

type Db = any;

async function orgTimezone(supabase: Db, orgId: string): Promise<string> {
  // The row the shell's other parts read, read once for all of them when the
  // request shares lookups (#900); null means ask for it as below.
  const { sharedOrgRow } = await import("@/lib/org-shared-row.server");
  const row = await sharedOrgRow(supabase, orgId);
  if (row) return (row.timezone as string | null) || DEFAULT_ORG_TIMEZONE;
  const { data } = await supabase
    .from("organizations")
    .select("timezone")
    .eq("id", orgId)
    .maybeSingle();
  return (data?.timezone as string | null) || DEFAULT_ORG_TIMEZONE;
}

/** The caller's clock for today: their shifts that touch the org's today,
 *  the open one among them, and the visits they have completed today. Also
 *  asked by getShellContext. */
export async function loadMyClock(supabase: Db, userId: string) {
  // The person's staff row is also the profile's: one read between them when
  // the request shares lookups (#900). Their active flag stands in for the
  // filter below; any trouble with the shared read and this reads for itself.
  let staff:
    { id: string; organization_id: string; display_name: string | null } | null | undefined;
  const { isSharingLookups } = await import("@/lib/caller-lookup.server");
  if (isSharingLookups(supabase)) {
    const { readMyStaffRow } = await import("@/lib/profile.functions");
    try {
      const mine = await readMyStaffRow(supabase, userId);
      staff = mine && mine.active === true ? mine : null;
    } catch {
      staff = undefined;
    }
  }
  if (staff === undefined) {
    const { data, error: staffErr } = await supabase
      .from("staff")
      .select("id, organization_id, display_name")
      .eq("user_id", userId)
      .eq("active", true)
      .maybeSingle();
    if (staffErr) throw readRefused(staffErr, "loadMyClock");
    staff = data;
  }
  if (!staff) {
    return {
      staff: null,
      timezone: DEFAULT_ORG_TIMEZONE,
      today: orgToday(DEFAULT_ORG_TIMEZONE),
      entries: [] as ClockEntry[],
      visitsCompletedToday: 0,
    };
  }
  const tz = await orgTimezone(supabase, staff.organization_id);
  const today = orgToday(tz);
  const from = new Date(orgMidnight(today, tz)).toISOString();
  const to = new Date(orgMidnight(addDays(today, 1), tz)).toISOString();

  const [entries, visits] = await Promise.all([
    supabase
      .from("time_entries")
      .select(ENTRY_COLUMNS)
      .eq("staff_id", staff.id)
      .lt("clock_in", to)
      .or(`clock_out.is.null,clock_out.gt."${from}"`)
      .order("clock_in", { ascending: true }),
    supabase
      .from("visits")
      .select("id", { count: "exact", head: true })
      .eq("assigned_staff_id", staff.id)
      .eq("status", "completed")
      .gte("completed_at", from)
      .lt("completed_at", to),
  ]);
  if (entries.error) throw readRefused(entries.error, "loadMyClock");
  if (visits.error) throw readRefused(visits.error, "loadMyClock");
  return {
    staff: { id: staff.id as string, display_name: staff.display_name as string },
    timezone: tz,
    today,
    entries: (entries.data ?? []) as ClockEntry[],
    visitsCompletedToday: visits.count ?? 0,
  };
}

export type MyClock = Awaited<ReturnType<typeof loadMyClock>>;

export const getMyClock = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => loadMyClock(context.supabase, context.userId));

const tapInput = z.object({
  /** The tap time, for a REPLAYED action. Absent on the live path. The SQL
   *  decides whether to believe it. */
  at: z.string().datetime().optional(),
});

export const clockIn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => tapInput.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const { data: id, error } = await context.supabase.rpc("clock_in", {
      _at: data.at ?? undefined,
    });
    if (error) throw writeRefused(error, "clockIn");
    return { id: id as string };
  });

export const clockOut = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => tapInput.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const { data: id, error } = await context.supabase.rpc("clock_out", {
      _at: data.at ?? undefined,
    });
    if (error) throw writeRefused(error, "clockOut");
    // Off the clock, the lock screen's Start button has nothing to start.
    // The app ends the route there too; this covers a clock-out replayed
    // from the offline queue, or made on another device.
    const { revokeActionTokens } = await import("@/lib/live-activity-action.server");
    await revokeActionTokens(context.userId, "clocked_out");
    // The day as it stands after the tap, for the summary the tech is shown.
    // The clock-out is already saved here, so the summary is best-effort: if
    // this re-read fails, report success with no summary and the client
    // refetches (#1318). Throwing would show a failure for a saved tap, and a
    // replayed one would count as a refusal.
    let clock: MyClock | null = null;
    try {
      clock = await loadMyClock(context.supabase, context.userId);
    } catch {
      clock = null;
    }
    return { id: (id as string | null) ?? null, clock };
  });

export const listTimesheet = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ weekOf: isoDay }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    // The same permission the table's policy and the office functions ask,
    // so the page cannot promise an edit the database will refuse.
    const { orgId } = await requirePermission(supabase, userId, "manage_users");
    const tz = await orgTimezone(supabase, orgId);
    const weekStart = mondayOf(data.weekOf);
    const from = new Date(orgMidnight(weekStart, tz)).toISOString();
    const to = new Date(orgMidnight(addDays(weekStart, 7), tz)).toISOString();

    const [staff, entries, visits, scheduled] = await Promise.all([
      supabase
        .from("staff")
        .select("id, display_name, active, is_field_tech")
        .eq("organization_id", orgId)
        .order("display_name", { ascending: true }),
      supabase
        .from("time_entries")
        .select(ENTRY_COLUMNS)
        .eq("organization_id", orgId)
        .lt("clock_in", to)
        .or(`clock_out.is.null,clock_out.gt."${from}"`)
        .order("clock_in", { ascending: true }),
      supabase
        .from("visits")
        .select("assigned_staff_id, completed_at")
        .eq("organization_id", orgId)
        .eq("status", "completed")
        .not("assigned_staff_id", "is", null)
        .gte("completed_at", from)
        .lt("completed_at", to),
      // What each person had on their route this week, by scheduled day and
      // any status. My Day counts "3 of 8 done" against this; the completed
      // count above is by the day each visit was completed, which is the day
      // its hours were worked. Showing both is what lets the two pages agree
      // (QA row 22: a tech with a full week of visits read as 0).
      supabase
        .from("visits")
        .select("assigned_staff_id, scheduled_on")
        .eq("organization_id", orgId)
        .not("assigned_staff_id", "is", null)
        .gte("scheduled_on", weekStart)
        .lte("scheduled_on", addDays(weekStart, 6)),
    ]);
    if (staff.error) throw readRefused(staff.error, "listTimesheet");
    if (entries.error) throw readRefused(entries.error, "listTimesheet");
    if (visits.error) throw readRefused(visits.error, "listTimesheet");
    if (scheduled.error) throw readRefused(scheduled.error, "listTimesheet");

    // Tips credited this week, for the payroll columns. Service-role and
    // scoped to this org after the manage_users check above: payments are
    // readable under RLS only to billing and finance roles, and the person
    // running payroll needs each tech's tip total without being handed the
    // payment ledger. Only the three columns the sheet needs are read.
    const tips = await loadWeekTips(orgId, from, to);

    const all = (staff.data ?? []) as {
      id: string;
      display_name: string;
      active: boolean;
      is_field_tech: boolean | null;
    }[];
    const rows = (entries.data ?? []) as ClockEntry[];
    const worked = new Set(rows.map((e) => e.staff_id));
    const visitedBy = new Set(
      ((visits.data ?? []) as { assigned_staff_id: string | null }[]).map(
        (v) => v.assigned_staff_id,
      ),
    );
    const tippedTo = new Set(tips.map((t) => t.tip_staff_id));
    // A row for everyone who runs routes, whether or not they clocked in --
    // an empty row beside a count of completed visits is the forgotten
    // clock-in the office needs to see -- plus anyone else who has hours or
    // visits this week (an owner who drove one day, a tech since deactivated).
    const onSheet = all.filter(
      (s) =>
        (s.active && s.is_field_tech !== false) ||
        worked.has(s.id) ||
        visitedBy.has(s.id) ||
        tippedTo.has(s.id),
    );
    return {
      timezone: tz,
      weekStart,
      today: orgToday(tz),
      staff: onSheet.map((s) => ({ id: s.id, display_name: s.display_name, active: s.active })),
      /** Who time can be added for: every active member of the team. */
      pickable: all
        .filter((s) => s.active)
        .map((s) => ({ id: s.id, display_name: s.display_name })),
      entries: rows,
      visits: (visits.data ?? []) as {
        assigned_staff_id: string | null;
        completed_at: string | null;
      }[],
      scheduled: (scheduled.data ?? []) as {
        assigned_staff_id: string | null;
        scheduled_on: string;
      }[],
      tips,
    };
  });

/** Tips credited to a person on payments received in [from, to). Received
 *  means the money arrived: `succeeded`, or `refunded` (which still arrived,
 *  per src/lib/revenue.ts). */
async function loadWeekTips(orgId: string, from: string, to: string): Promise<ReceivedTip[]> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { receivedPaymentStatuses } = await import("@/lib/revenue");
  const { data, error } = await supabaseAdmin
    .from("payments")
    .select("tip_staff_id, tip_cents, paid_at")
    .eq("organization_id", orgId)
    .in("status", receivedPaymentStatuses())
    .gt("tip_cents", 0)
    .not("tip_staff_id", "is", null)
    .gte("paid_at", from)
    .lt("paid_at", to);
  if (error) throw readRefused(error, "loadWeekTips");
  return (data ?? []) as ReceivedTip[];
}

const note = z.string().trim().max(500).optional();

export const editTimeEntry = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        id: z.string().uuid(),
        clockIn: z.string().datetime(),
        /** Null leaves a running shift running. */
        clockOut: z.string().datetime().nullable(),
        note,
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("office_edit_time_entry", {
      _id: data.id,
      _clock_in: data.clockIn,
      // The SQL function takes NULL: it leaves a running shift running.
      _clock_out: data.clockOut as string,
      _note: data.note ?? "",
    });
    if (error) throw writeRefused(error, "editTimeEntry");
    return { ok: true };
  });

export const addTimeEntry = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        staffId: z.string().uuid(),
        clockIn: z.string().datetime(),
        clockOut: z.string().datetime(),
        note,
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: id, error } = await context.supabase.rpc("office_add_time_entry", {
      _staff_id: data.staffId,
      _clock_in: data.clockIn,
      _clock_out: data.clockOut,
      _note: data.note ?? "",
    });
    if (error) throw writeRefused(error, "addTimeEntry");
    return { id: id as string };
  });
