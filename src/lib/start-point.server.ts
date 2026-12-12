// The server's read of lib/start-point's question, for surfaces with no browser
// to ask it: the same three columns as getStartPoints (visits.functions.ts).
// Service role, because a customer, a cron job and a calendar app have no
// session, and a technician's own session need not see every row counted.
// Every query is pinned to one organization.
import type { SupabaseClient } from "@supabase/supabase-js";
import { hasStartPoint, type StartPoints } from "@/lib/start-point";
import { pageReadRefused } from "@/lib/portal-error";

/** Any client's query builder, without the generated schema's table names. */
export type Db = Pick<SupabaseClient, "from">;

async function admin(): Promise<Db> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as unknown as Db;
}

export async function loadStartPoints(db: Db, orgId: string): Promise<StartPoints> {
  const counted = (table: string, lat: string, lng: string) =>
    db
      .from(table)
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .eq("active", true)
      .not(lat, "is", null)
      .not(lng, "is", null);
  const [org, staff, dumps] = await Promise.all([
    db.from("organizations").select("latitude, longitude").eq("id", orgId).maybeSingle(),
    counted("staff", "start_latitude", "start_longitude"),
    counted("waste_disposal_facilities", "latitude", "longitude"),
  ]);
  for (const r of [org, staff, dumps])
    if (r.error) throw pageReadRefused(r.error, "loadStartPoints");
  return {
    orgHasLocation: org.data?.latitude != null && org.data?.longitude != null,
    staffWithStart: (staff.count as number) ?? 0,
    disposalSites: (dumps.count as number) ?? 0,
  };
}

/** Whether the business has a real start point. A failed read answers no, as
 *  the board does: a time is left out rather than guessed. */
export async function orgHasStartPoint(orgId: string, db?: Db): Promise<boolean> {
  try {
    return hasStartPoint(await loadStartPoints(db ?? (await admin()), orgId));
  } catch (e) {
    console.warn("start point lookup failed; leaving estimated times out", e);
    return false;
  }
}
