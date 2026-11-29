// The calendar feed's event times, with no start point (#1011-2).
// calendar_feed_events returns neither the business nor the booked time, so
// both are read here. Throws on a failed read.
import type { FeedPayload } from "@/lib/calendar-feed";
import { hasStartPoint } from "@/lib/start-point";
import { statableWindow } from "@/lib/start-point-eta";
import { loadStartPoints, type Db } from "@/lib/start-point.server";
import { fetchAllPages } from "@/lib/supabase-paging.server";

type Booked = {
  id: string;
  scheduled_on: string;
  start_time: string | null;
  duration_min: number | null;
};

/** What the SQL returns also says which days it covers. */
type Feed = FeedPayload & { from: string; through: string };

export async function statableFeed(db: Db, tokenHash: string, feed: Feed): Promise<Feed> {
  if (!feed.events.some((e) => e.eta_start || e.eta_end)) return feed;
  const { data: link, error } = await db
    .from("calendar_feeds")
    .select("organization_id")
    .eq("token_hash", tokenHash)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!link) throw new Error("calendar link not found");
  const orgId = link.organization_id as string;
  if (hasStartPoint(await loadStartPoints(db, orgId))) return feed;

  const rows = await fetchAllPages<Booked>((a, b) =>
    db
      .from("visits")
      .select("id, scheduled_on, start_time, duration_min")
      .eq("organization_id", orgId)
      .not("start_time", "is", null)
      .gte("scheduled_on", feed.from)
      .lte("scheduled_on", feed.through)
      .order("id")
      .range(a, b),
  );
  const booked = new Map(rows.map((r) => [r.id, r]));
  return {
    ...feed,
    events: feed.events.map((e) => {
      const b = booked.get(e.id);
      return {
        ...e,
        ...statableWindow(
          false,
          { ...b, scheduled_on: e.scheduled_on, eta_start: e.eta_start, eta_end: e.eta_end },
          feed.timezone,
        ),
      };
    }),
  };
}
