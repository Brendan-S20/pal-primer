// The browser half of lib/host-sms-consent.ts: keep the latest answer the
// page around an embedded form has sent.
import { useEffect, useState } from "react";
import {
  HOST_SMS_CONSENT_MESSAGE,
  parseHostConsentMessage,
  type HostSmsConsent,
} from "@/lib/host-sms-consent";

const BUFFER = "__hsHostSmsConsent";

/** Put in the server's HTML. A website sends the answer when the frame
 *  loads, which can be before React has hydrated; this holds the latest one
 *  from the parent until the form is listening. */
export const HOST_CONSENT_BUFFER_SCRIPT = `if(window.parent!==window){window.addEventListener("message",function(e){if(e.source===window.parent&&e.data&&e.data.type===${JSON.stringify(HOST_SMS_CONSENT_MESSAGE)})window.${BUFFER}={data:e.data,origin:e.origin}})}`;

/** Null until the host page has sent a valid answer, and always null when
 *  this is not an embedded form. */
export function useHostSmsConsent(embedded: boolean): HostSmsConsent | null {
  const [answer, setAnswer] = useState<HostSmsConsent | null>(null);
  useEffect(() => {
    // Not framed, "the parent" is this window, and its own messages would pass.
    if (!embedded || window.parent === window) return;
    const take = (data: unknown, origin: string) => {
      const next = parseHostConsentMessage(data, origin);
      if (next) setAnswer(next);
    };
    const held = (window as any)[BUFFER];
    if (held) take(held.data, held.origin);
    const onMessage = (e: MessageEvent) => {
      if (e.source === window.parent) take(e.data, e.origin);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [embedded]);
  return answer;
}
