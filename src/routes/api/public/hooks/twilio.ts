import { createFileRoute } from "@tanstack/react-router";
import { errorTag } from "@/lib/error-tag";
import { RECEPTIONIST_LAUNCHED } from "@/lib/receptionist-launch";
import { verifyTwilioInbound } from "@/lib/twilio-inbound-auth.server";
import { classifyReply } from "@/lib/platform-replies";
import { SMS_START_WORDS, SMS_STOP_WORDS } from "@/lib/sms-keywords";
import type { ThreadState } from "@/lib/receptionist-thread.server";

// Inbound SMS webhook.
// Configure in Twilio Console for each number as the "A MESSAGE COMES IN" URL:
//   https://<host>/api/public/hooks/twilio?s=<TWILIO_INBOUND_SECRET>
// (POST, application/x-www-form-urlencoded)

export const Route = createFileRoute("/api/public/hooks/twilio")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const url = new URL(request.url);

        // Twilio always posts application/x-www-form-urlencoded, but this is a
        // PUBLIC endpoint and anyone can post anything to it. `formData()`
        // THROWS on a body it cannot parse — a JSON body, an empty body, a wrong
        // content-type — and an unhandled throw here is a 500.
        //
        // A 500 on a public endpoint is worth avoiding for its own sake, but the
        // specific reason is today's: the email queue processor returned an
        // opaque 500 every minute for hours and nothing could tell which of
        // three variables was missing. An unparseable body is a bad request and
        // should say so, so a real 500 from this route stays meaningful.
        let form: FormData;
        try {
          form = await request.formData();
        } catch {
          return new Response("expected application/x-www-form-urlencoded", { status: 400 });
        }
        const params: Record<string, string> = {};
        for (const [k, v] of form.entries()) params[k] = String(v);
        const from = params.From ?? "";
        const to = params.To ?? "";
        const body = (params.Body ?? "").trim();
        const sid = params.MessageSid || null;
        const signature = request.headers.get("X-Twilio-Signature");

        if (!from || !to) {
          return xml("<Response/>", 200);
        }

        // HoundStack's own toll-free number FIRST, before any business is
        // looked up. It texts account holders only, so a text sent to it is
        // from an account holder or a stranger and is never routed into a
        // business's client conversation, even if some org's legacy
        // sms_from_number were (wrongly) the same number. STOP, START and HELP
        // are answered in HoundStack's name. See lib/platform-inbound.server.
        const { platformAccountHolderFrom } = await import("@/lib/twilio-credentials.server");
        const { samePhone } = await import("@/lib/platform-replies");
        const platform = platformAccountHolderFrom();
        if (platform && samePhone(to, platform)) {
          const { handlePlatformReply } = await import("@/lib/platform-inbound.server");
          const r = await handlePlatformReply({
            requestUrl: request.url,
            pathWithQuery: url.pathname + url.search,
            params,
            signature,
            from,
            to,
            body,
            sid,
          });
          if (r.status === 401) return new Response("unauthorized", { status: 401 });
          return r.reply
            ? xml(`<Response><Message>${escapeXml(r.reply)}</Message></Response>`, 200)
            : xml("<Response/>", 200);
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

        // Match org by sms_from_number == To: a business's OWN number.
        const { data: org } = await supabaseAdmin
          .from("organizations")
          // name/contact are not decoration: carrier rules require the BRAND to
          // identify itself in every STOP and HELP auto-reply, and require HELP
          // to give a real support contact.
          .select("id, slug, name, timezone, contact_email, contact_phone, sms_from_number, ai_receptionist_enabled, ai_receptionist_faq, ai_receptionist_persona")
          .eq("sms_from_number", to)
          .maybeSingle();
        if (!org) {
          console.warn("Inbound SMS: no org for To=", to);
          return xml("<Response/>", 200);
        }

        // Authn. SIGNATURE FIRST — see lib/twilio-inbound-auth.server. The old
        // order checked the shared query secret first, which made the stronger
        // check unreachable and left one platform-wide credential, carried in a
        // URL, as the whole of inbound authentication for every tenant.
        const auth = await verifyTwilioInbound({
          requestUrl: request.url,
          pathWithQuery: url.pathname + url.search,
          params,
          signature,
          orgId: org.id,
        });
        if (!auth.ok) return new Response("unauthorized", { status: 401 });

        // Replay/idempotency (M2): ignore a MessageSid we've already processed so
        // a captured request can't re-toggle opt-out or re-invoke the (paid) AI
        // receptionist.
        if (sid) {
          const { data: dup } = await supabaseAdmin
            .from("messages").select("id").eq("twilio_sid", sid).limit(1).maybeSingle();
          if (dup) return xml("<Response/>", 200);
        }

        // Match the client by phone. Twilio sends +1XXXXXXXXXX and the office
        // may have typed ten digits, so compare as `samePhone` does: comparing
        // every digit left that client a stranger, and their STOP unrecorded.
        // Sanitized sender for the history filter — strip anything that isn't a
        // phone char so it can't inject PostgREST .or() filter syntax (L5).
        const safeFrom = from.replace(/[^+\d]/g, "");
        const { data: candidates } = await supabaseAdmin
          .from("clients")
          .select("id, primary_phone, sms_opt_out")
          .eq("organization_id", org.id)
          .not("primary_phone", "is", null);
        // STOP and START belong to the number, so they reach every client
        // record that carries it, not only the first.
        const sameNumber = (candidates ?? []).filter((c) => samePhone(c.primary_phone, from));
        const client = sameNumber[0];

        // What has already been said to this phone, when the receptionist is
        // on for this business (receptionist-thread.server).
        const receptionistOn = !!(RECEPTIONIST_LAUNCHED && org.ai_receptionist_enabled);
        let thread: ThreadState | null = null;
        if (receptionistOn && body) {
          const { receptionistThread } = await import("@/lib/receptionist-thread.server");
          thread = await receptionistThread(supabaseAdmin, {
            orgId: org.id,
            clientId: client?.id ?? null,
            phone: from,
          });
        }

        // STOP / START / HELP keyword handling per carrier rules.
        const upper = body.toUpperCase();
        const isStop = SMS_STOP_WORDS.includes(upper);
        // YES also answers a question ("Book Tuesday?"). It is one when the
        // sender is not opted out and the last thing sent to them was the
        // receptionist's or a person's. START and UNSTOP always resubscribe.
        const yesIsAnAnswer =
          upper === "YES" && !sameNumber.some((c) => c.sms_opt_out) && !!thread?.awaitingAnswer;
        const isStart = SMS_START_WORDS.includes(upper) && !yesIsAnAnswer;
        let reply: string | null = null;
        let aiHandled = false;
        let escalated = false;
        // The BRAND has to name itself in every one of these. A reply that says
        // "contact your service provider" identifies nobody, gives the recipient
        // nowhere to go, and is the shape that fails a toll-free or 10DLC
        // verification review — the requirement is the brand name in the STOP
        // confirmation, and the brand name PLUS a real support contact in HELP.
        const brand = (org as any).name?.trim() || "HoundStack";
        const supportContact =
          (org as any).contact_phone?.trim() ||
          (org as any).contact_email?.trim() ||
          "support@houndstack.com";
        // Keywords are answered for EVERY sender, not only a known client.
        // A stranger's "STOP" used to fall through to the AI receptionist,
        // which wrote it a reply. Twilio's own opt-out list still blocks the
        // number afterwards; the record kept here is the client's flag, so
        // the office sees it.
        if (isStop) {
          for (const c of sameNumber) {
            await supabaseAdmin.from("clients").update({ sms_opt_out: true }).eq("id", c.id);
          }
          reply =
            `${brand}: You are unsubscribed and will receive no further messages. ` +
            `Reply START to resubscribe or HELP for help.`;
        } else if (isStart) {
          for (const c of sameNumber) {
            await supabaseAdmin.from("clients").update({ sms_opt_out: false }).eq("id", c.id);
          }
          reply =
            `${brand}: You are resubscribed to service messages. ` +
            `Msg & data rates may apply. Reply STOP to opt out or HELP for help.`;
        } else if (upper === "HELP" || upper === "INFO") {
          reply =
            `${brand}: Service and account messages. For help contact ${supportContact}. ` +
            `Msg & data rates may apply. Reply STOP to opt out.`;
        } else if (client) {
          // ENT / DNE, answering this business's "on my way" text, which went
          // from this number. See lib/gate-reply.server.
          const gate = classifyReply(body);
          if (gate === "enter" || gate === "do_not_enter") {
            const { answerGateReply } = await import("@/lib/gate-reply.server");
            reply = await answerGateReply({
              supabaseAdmin,
              orgId: org.id,
              phone: from,
              kind: gate,
              tz: (org as any).timezone ?? null,
              brand,
              contact: supportContact,
            });
          }
        }

        const { data: inboundMsg } = await supabaseAdmin.from("messages").insert({
          organization_id: org.id,
          client_id: client?.id ?? null,
          direction: "inbound",
          body,
          from_number: from,
          to_number: to,
          twilio_sid: sid,
          status: "received",
        }).select("id").single();
        // #988: count what came in. Twilio's NumSegments when it sends one.
        {
          const { recordSmsSegments } = await import("@/lib/sms-usage.server");
          const reported = Number(params.NumSegments);
          await recordSmsSegments({
            orgId: org.id,
            direction: "inbound",
            kind: "inbound",
            body: params.Body ?? "",
            twilioSid: sid,
            numSegments: Number.isFinite(reported) ? reported : null,
          });
        }

        // At most AI_REPLIES_PER_SENDER_PER_HOUR model replies to one number.
        // The monthly cap is the only other brake, and an inbound text is the
        // one AI call nobody at the business started: a spammer, or two
        // automated systems answering each other, would spend the tenant's
        // whole allowance (and its overage) from one phone. Past the limit the
        // text still lands in Messages and the office is notified below.
        let senderThrottled = false;
        if (!reply && RECEPTIONIST_LAUNCHED && org.ai_receptionist_enabled && body) {
          const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
          const { count } = await supabaseAdmin
            .from("ai_receptionist_logs")
            .select("id", { count: "exact", head: true })
            .eq("organization_id", org.id)
            .eq("from_number", from)
            .gte("created_at", since);
          senderThrottled = (count ?? 0) >= AI_REPLIES_PER_SENDER_PER_HOUR;
        }

        // AI receptionist: only if enabled, not a keyword, not opted out, not
        // past the per-sender limit, and not while a person has the thread.
        if (
          !reply &&
          !thread?.paused &&
          RECEPTIONIST_LAUNCHED &&
          org.ai_receptionist_enabled &&
          !(client?.sms_opt_out) &&
          !senderThrottled &&
          body
        ) {
          const { runAiReceptionist } = await import("@/lib/ai-receptionist.server");
          const { data: hist } = await supabaseAdmin
            .from("messages")
            .select("direction, body, created_at")
            .eq("organization_id", org.id)
            .or(`from_number.eq.${safeFrom},to_number.eq.${safeFrom}`)
            .order("created_at", { ascending: false })
            .limit(10);
          const history = (hist ?? [])
            .reverse()
            .filter((m: any) => m.body && m.body !== body)
            .map((m: any) => ({
              direction: m.direction as "inbound" | "outbound",
              body: m.body as string,
            }));

          const result = await runAiReceptionist({
            organizationId: org.id,
            orgSlug: (org as any).slug ?? "",
            fromNumber: from,
            toNumber: to,
            userText: body,
            clientId: client?.id ?? null,
            persona: org.ai_receptionist_persona ?? "",
            faq: org.ai_receptionist_faq ?? null,
            history,
          });
          if (result.reply) {
            // Said by the code, not left to the model: the first text this
            // phone gets from the receptionist says it is automated.
            reply = thread?.firstReply
              ? `${brand} automated assistant: ${result.reply}`
              : result.reply;
            aiHandled = true;
          }
          escalated = !!result.escalated;
          await supabaseAdmin.from("ai_receptionist_logs").insert({
            organization_id: org.id,
            inbound_message_id: inboundMsg?.id ?? null,
            from_number: from,
            user_text: body,
            reply_text: aiHandled ? reply : result.reply,
            tool_calls: result.toolCalls as any,
            model: result.model,
            latency_ms: result.latencyMs,
            error: result.error,
            escalated: result.escalated,
          });
        }

        // Ping the office when a human is needed: the AI escalated, or an
        // inbound text got no automated answer at all.
        if (body && (escalated || (!reply && !aiHandled))) {
          try {
            const { notifyRoles } = await import("@/lib/notify-center.server");
            await notifyRoles(["owner", "office_manager", "dispatcher"], {
              orgId: org.id,
              type: escalated ? "receptionist_escalation" : "inbound_sms",
              title: escalated ? "AI receptionist needs a human" : "New text needs a reply",
              body: `${from}: ${body.slice(0, 120)}`,
              link: "/messages",
            });
          } catch (e) {
            console.error("inbound in-app notification failed", errorTag(e));
          }
        }

        if (reply) {
          // Log outbound (TwiML replies aren't captured by status callbacks)
          await supabaseAdmin.from("messages").insert({
            organization_id: org.id,
            client_id: client?.id ?? null,
            direction: "outbound",
            body: reply,
            from_number: to,
            to_number: from,
            status: "sent",
            ai_handled: aiHandled,
          });
          {
            // A TwiML reply is sent by Twilio, not by sendTwilioSms, so count it
            // here. Twilio reports no SID for it, so it is keyed to the inbound
            // SID it answers: a retried webhook (Twilio retries one that timed
            // out while the first is still running) is then counted once.
            const { recordSmsSegments, twimlReplySid } = await import("@/lib/sms-usage.server");
            await recordSmsSegments({
              orgId: org.id,
              direction: "outbound",
              kind: aiHandled ? "client_message" : "stop_help",
              body: reply,
              twilioSid: twimlReplySid(sid),
            });
          }
          return xml(
            `<Response><Message>${escapeXml(reply)}</Message></Response>`,
            200,
          );
        }
        return xml("<Response/>", 200);
      },
    },
  },
});

const AI_REPLIES_PER_SENDER_PER_HOUR = 10;

function xml(body: string, status: number) {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/xml; charset=utf-8" },
  });
}
function escapeXml(s: string) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
