// The "OK to text me" answer a business's own website sends to the embedded
// quote form. The box is on THEIR page, above the iframe, so the form cannot
// see it: the page posts the answer in, the form sends it with the request,
// and the server stores it on the lead (and the signup request).
//
// Everything here is a stranger's input twice over (the message, then the
// request body), so one schema holds both. An answer that fails it is dropped
// and the request goes through without one: no answer is never a yes, and a
// bad field must not cost the business a lead.
//
// Nothing here sends a text or turns texting on, and nothing logs the number
// or the answer.
import { z } from "zod";

export const HOST_SMS_CONSENT_MESSAGE = "houndstack:sms-consent";
export const HOST_SMS_CONSENT_SOURCE = "host_page";
export const HOST_CONSENT_TEXT_MAX = 600;
export const HOST_CONSENT_PAGE_MAX = 500;
/** record_client_sms_consent refuses wording shorter than this. */
const TEXT_MIN = 10;
const ORIGIN_MAX = 300;
/** The visitor's clock is not the server's. */
const CLOCK_SKEW_MS = 5 * 60_000;

function webUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

export const hostSmsConsentSchema = z.object({
  consent: z.boolean(),
  /** When the visitor last changed the box; null if they never touched it. */
  at: z
    .string()
    .max(40)
    .datetime({ offset: true })
    .refine((v) => Date.parse(v) <= Date.now() + CLOCK_SKEW_MS)
    .nullable(),
  text: z
    .string()
    .max(HOST_CONSENT_TEXT_MAX)
    .refine((v) => v.trim().length >= TEXT_MIN),
  page: z
    .string()
    .max(HOST_CONSENT_PAGE_MAX)
    .refine((v) => !!webUrl(v)),
  origin: z
    .string()
    .max(ORIGIN_MAX)
    .refine((v) => webUrl(v)?.origin === v),
});

export type HostSmsConsent = z.infer<typeof hostSmsConsentSchema>;

/** The request-body field. Invalid reads as not sent. */
export const hostSmsConsentField = hostSmsConsentSchema.optional().catch(undefined);

/** The answer in a `message` event's data, or null when it is not one. The
 *  caller has already checked that the event came from the parent window. */
export function parseHostConsentMessage(data: unknown, origin: string): HostSmsConsent | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.type !== HOST_SMS_CONSENT_MESSAGE) return null;
  const parsed = hostSmsConsentSchema.safeParse({ ...d, origin });
  return parsed.success ? parsed.data : null;
}

export type HostConsentColumns = {
  sms_consent: boolean | null;
  sms_consent_at: string | null;
  sms_consent_text: string | null;
  /** The number a yes covers. Only ever set beside a yes. */
  sms_consent_phone: string | null;
  sms_consent_page: string | null;
  sms_consent_origin: string | null;
  sms_consent_received_at: string | null;
  sms_consent_source: string | null;
};

/** For a row being brought up to date by an answer that records nothing. */
export const NO_HOST_CONSENT: HostConsentColumns = {
  sms_consent: null,
  sms_consent_at: null,
  sms_consent_text: null,
  sms_consent_phone: null,
  sms_consent_page: null,
  sms_consent_origin: null,
  sms_consent_received_at: null,
  sms_consent_source: null,
};

/**
 * What a row stores for an answer, or null for nothing. A no is stored as no.
 * A yes counts only with a phone number to cover, and only when the visitor
 * ticked the box themselves (`at` is set): a box nobody touched agreed to
 * nothing.
 */
export function hostConsentColumns(
  answer: HostSmsConsent,
  phone: string | null | undefined,
  receivedAt: Date = new Date(),
): HostConsentColumns | null {
  const number = (phone ?? "").trim();
  if (answer.consent && (number.replace(/\D/g, "").length < 7 || !answer.at)) return null;
  return {
    sms_consent: answer.consent,
    sms_consent_at: answer.at,
    sms_consent_text: answer.text,
    sms_consent_phone: answer.consent ? number : null,
    sms_consent_page: answer.page,
    sms_consent_origin: answer.origin,
    sms_consent_received_at: receivedAt.toISOString(),
    sms_consent_source: HOST_SMS_CONSENT_SOURCE,
  };
}

/** The app can be live before its migration is: a write naming a consent
 *  column that is not there yet. The caller writes the row without the answer
 *  rather than losing the request. */
export function isMissingConsentColumn(
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  return (
    !!error &&
    (error.code === "PGRST204" || error.code === "42703") &&
    /sms_consent/.test(error.message ?? "")
  );
}
