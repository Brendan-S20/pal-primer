// The words a client texts to turn texting off and on again, and whether a
// client who is opted out got there that way. Read by the Twilio hook, which
// acts on them, and the client page, which says why texting is off.
import { samePhone } from "@/lib/platform-replies";

export const SMS_STOP_WORDS = ["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT"];
export const SMS_START_WORDS = ["START", "YES", "UNSTOP"];

/**
 * True when the last STOP or START word this business received from the client
 * or their number was a STOP. sms_opt_out alone cannot say: the portal switch,
 * the office and an import set it too. A failed read answers false, and the
 * page then says only that texting is off.
 */
export async function optedOutByStop(
  supabase: any,
  client: { id: string; organization_id: string; primary_phone: string | null },
): Promise<boolean> {
  const last10 = (client.primary_phone ?? "").replace(/\D/g, "").slice(-10);
  const words = [...SMS_STOP_WORDS, ...SMS_START_WORDS].map((w) => `body.ilike.${w}`).join(",");
  // Stored numbers are as Twilio sent them (+1XXXXXXXXXX), so the last four
  // digits narrow the read and samePhone decides.
  const who =
    last10.length === 10
      ? `client_id.eq.${client.id},from_number.like.%${last10.slice(-4)}`
      : `client_id.eq.${client.id}`;
  const { data, error } = await supabase
    .from("messages")
    .select("client_id, from_number, body")
    .eq("organization_id", client.organization_id)
    .eq("direction", "inbound")
    .or(who)
    .or(words)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) return false;
  const latest = (data ?? []).find(
    (m: { client_id: string | null; from_number: string | null }) =>
      m.client_id === client.id || samePhone(m.from_number, client.primary_phone),
  );
  return !!latest && SMS_STOP_WORDS.includes(String(latest.body).trim().toUpperCase());
}
