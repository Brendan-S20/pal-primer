import { writeRefused } from "@/lib/error-tag";
import { pageReadRefused, saveNotFinished } from "@/lib/portal-error";
// Consent for HoundStack's own texts to an account holder (#1218).
//
// The live consent is organizations.sms_consent_{at,phone,text}, written by
// recordSmsConsent. All three null means no account text may go.

/** Four years from the withdrawal: the TCPA limitation period, as in
 *  purge_locked_account (20261009170000), counted from when texting could last
 *  have happened. */
const RETAIN_YEARS = 4;

/** `sms_consent_records.source` for a consent its holder took back; the row's
 *  `archived_at` is when. */
export const WITHDRAWN_SOURCE = "organizations:withdrawn";

/** Digits, with the US country code a ten-digit number leaves out. */
function dialled(phone: string | null | undefined): string {
  const digits = (phone ?? "").replace(/\D/g, "");
  return digits.length === 10 ? `1${digits}` : digits;
}

type ReadFailure = (error: { message?: string }) => Error;

/** `refused` picks the sentence: the send and the withdrawal were pressed, the
 *  settings card is a load. */
async function liveConsent(db: any, orgId: string, refused: ReadFailure) {
  const { data, error } = await db
    .from("organizations")
    .select("sms_consent_at, sms_consent_phone, sms_consent_text")
    .eq("id", orgId)
    .maybeSingle();
  if (error) throw refused(error);
  return data?.sms_consent_at
    ? (data as {
        sms_consent_at: string;
        sms_consent_phone: string | null;
        sms_consent_text: string | null;
      })
    : null;
}

/** Throws unless this business's consent is live and covers `to`. A read that
 *  fails throws too: no answer is not consent. */
export async function assertAccountHolderConsented(orgId: string, to: string): Promise<void> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const consent = await liveConsent(supabaseAdmin, orgId, (e) =>
    saveNotFinished("assertAccountHolderConsented", e),
  );
  const covered = dialled(consent?.sms_consent_phone);
  if (!covered || covered !== dialled(to)) {
    throw new Error("No texting consent on file for this number. The text was not sent.");
  }
}

export async function readAccountTextConsent(orgId: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const db = supabaseAdmin as any;
  const consent = await liveConsent(db, orgId, (e) => pageReadRefused(e, "readAccountTextConsent"));
  if (consent) {
    return {
      phone: consent.sms_consent_phone,
      consentedAt: consent.sms_consent_at,
      withdrawnAt: null as string | null,
    };
  }
  const { data, error } = await db
    .from("sms_consent_records")
    .select("archived_at")
    .eq("organization_id", orgId)
    .eq("subject", "account_holder")
    .eq("source", WITHDRAWN_SOURCE)
    .order("archived_at", { ascending: false })
    .limit(1);
  if (error) throw pageReadRefused(error, "readAccountTextConsent");
  return {
    phone: null as string | null,
    consentedAt: null as string | null,
    withdrawnAt: (data?.[0]?.archived_at ?? null) as string | null,
  };
}

/**
 * Takes the business's consent back. The record is written BEFORE the live
 * columns are cleared, so the evidence of what was agreed to, and when it was
 * withdrawn, is never lost to a half-finished run: if a write fails the caller
 * is told and can try again.
 */
export async function withdrawAccountTextConsent(orgId: string, userId: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const db = supabaseAdmin as any;
  const consent = await liveConsent(db, orgId, (e) =>
    writeRefused(e, "withdrawAccountTextConsent"),
  );
  if (!consent) return { withdrawn: false };

  const now = new Date();
  const retainUntil = new Date(now);
  retainUntil.setUTCFullYear(retainUntil.getUTCFullYear() + RETAIN_YEARS);

  const { error: archiveError } = await db.from("sms_consent_records").upsert(
    {
      organization_id: orgId,
      subject: "account_holder",
      subject_id: orgId,
      phone: consent.sms_consent_phone,
      consent_text: consent.sms_consent_text,
      consent_at: consent.sms_consent_at,
      source: WITHDRAWN_SOURCE,
      archived_at: now.toISOString(),
      retain_until: retainUntil.toISOString(),
    },
    { onConflict: "subject,subject_id,consent_at" },
  );
  if (archiveError) throw writeRefused(archiveError, "withdrawAccountTextConsent");

  // Who did it. No number here: the record above holds it.
  const { error: auditError } = await db.from("platform_admin_audit").insert({
    actor_user_id: userId,
    organization_id: orgId,
    action: "sms_consent_withdrawn",
    after_json: { consent_at: consent.sms_consent_at, withdrawn_at: now.toISOString() },
  });
  if (auditError) throw writeRefused(auditError, "withdrawAccountTextConsent");

  // Only the consent that was just recorded: one given in between stays.
  const { data: cleared, error } = await db
    .from("organizations")
    .update({ sms_consent_at: null, sms_consent_phone: null, sms_consent_text: null })
    .eq("id", orgId)
    .eq("sms_consent_at", consent.sms_consent_at)
    .select("id");
  if (error) throw writeRefused(error, "withdrawAccountTextConsent");
  if (!cleared?.length) {
    throw new Error("Your texting consent was not withdrawn. Reload the page and try again.");
  }
  return { withdrawn: true };
}
