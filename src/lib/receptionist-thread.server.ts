/** What has already been said to one phone, as far as the AI receptionist
 *  cares (#1213). Read by the inbound text hook, only while the receptionist
 *  is on for the business. Always scoped to that business. */

const PAUSE_HOURS = 24;

export type ThreadState = {
  /** The last text to this phone was the receptionist's, or typed by staff:
   *  a "Yes" now is an answer to it, not a request to resubscribe. */
  awaitingAnswer: boolean;
  /** A person has this conversation: handed off, or staff replied, lately. */
  paused: boolean;
  /** The receptionist has not texted this phone before. */
  firstReply: boolean;
};

export async function receptionistThread(
  db: any,
  p: { orgId: string; clientId: string | null; phone: string; now?: Date },
): Promise<ThreadState> {
  const now = p.now ?? new Date();
  const since = new Date(now.getTime() - PAUSE_HOURS * 60 * 60 * 1000).toISOString();
  // Stripped so a sender cannot write PostgREST .or() syntax.
  const phone = p.phone.replace(/[^+\d]/g, "");
  // Staff and automated texts store the client's number as the office typed
  // it, so a known client is matched by id as well.
  const toThem = p.clientId
    ? `client_id.eq.${p.clientId},to_number.eq.${phone}`
    : `to_number.eq.${phone}`;
  const sent = (columns: string) =>
    db
      .from("messages")
      .select(columns)
      .eq("organization_id", p.orgId)
      .eq("direction", "outbound")
      .neq("status", "failed")
      .or(toThem);

  const [last, staff, handoff, ai] = await Promise.all([
    sent("ai_handled, staff_id, visit_id").order("created_at", { ascending: false }).limit(1),
    // Typed by a person: staff and no visit. "On my way" and reminders carry
    // the visit they are about.
    sent("id").not("staff_id", "is", null).is("visit_id", null).gte("created_at", since).limit(1),
    db
      .from("ai_receptionist_logs")
      .select("id")
      .eq("organization_id", p.orgId)
      .eq("from_number", p.phone)
      .eq("escalated", true)
      .gte("created_at", since)
      .limit(1),
    sent("id").eq("ai_handled", true).limit(1),
  ]);

  const m = last.data?.[0];
  return {
    awaitingAnswer: !!m && (!!m.ai_handled || (!!m.staff_id && !m.visit_id)),
    // A read that failed keeps the receptionist quiet: the office is told
    // about the text either way.
    paused: !!(staff.error || handoff.error || staff.data?.length || handoff.data?.length),
    // And one that failed here says "automated" again, rather than not at all.
    firstReply: !ai.data?.length,
  };
}
