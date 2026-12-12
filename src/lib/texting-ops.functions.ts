import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { RegistrationStatus } from "@/lib/texting-registration";
import { QUEUE_STATUSES, sortTextingQueue } from "@/lib/texting-rejection";
import { canSubmit } from "@/lib/texting-registration";
import { accessNotChecked } from "@/lib/admin-load-error";
import { readRefused } from "@/lib/error-tag";

// site-r2-05: the admin/ops half of "Under review". A business that has
// added Managed texting and submitted its details waits here until a
// HoundStack admin presses Activate on /platform/addons. Texting switches on
// when both the admin and the carrier have approved, in either order
// (lib/managed-texting `shouldActivate`, lib/twilio-provisioning.server
// `opsActivateTexting`).
//
// #972: rejected and stopped (failed) filings are in the queue too, with
// Twilio's reason, the resubmit-by date and the last error, sorted by that
// deadline first. They left the queue on rejection and lived only in an
// email to admins, so a fix could miss Twilio's seven-day window.
//
// Platform admins only, checked against is_platform_admin like every other
// /platform function. Never returns a SID, a token or an EIN: the reason and
// the error are stored scrubbed (twilio-provisioning.server `scrub`).

async function assertPlatformAdmin(supabase: any, userId: string) {
  const { data, error } = await supabase.rpc("is_platform_admin", { _user_id: userId });
  if (error) throw accessNotChecked(error, "texting-ops");
  if (!data) throw new Error("Forbidden");
}

export type TextingReviewRow = {
  organizationId: string;
  businessName: string;
  legalName: string | null;
  status: RegistrationStatus;
  phoneNumber: string | null;
  submittedAt: string | null;
  approvedAt: string | null;
  opsApprovedAt: string | null;
  lastError: string | null;
  /** Twilio's rejection reason, as Twilio worded it (scrubbed). */
  rejectionReason: string | null;
  /** Twilio's error code for the rejection, e.g. "30493". */
  rejectionCode: string | null;
  /** Twilio's edit_expiration: resubmit by then to keep priority review. */
  resubmitDeadline: string | null;
};

export const listTextingReviews = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<{ rows: TextingReviewRow[] }> => {
    await assertPlatformAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const db = supabaseAdmin as any;
    const { data, error } = await db
      .from("org_texting_registrations")
      .select(
        "organization_id, status, legal_name, phone_number, submitted_at, approved_at, ops_approved_at, last_error, rejection_reason, rejection_code, resubmit_deadline, updated_at",
      )
      // #972 review: "submitting" too, for a submit that died partway. Only
      // one past STALE_SUBMIT_MS is kept (below): a live one is still running.
      .in("status", [...QUEUE_STATUSES, "submitting"])
      .order("submitted_at", { ascending: true });
    if (error) throw readRefused(error, "listTextingReviews");
    const ids = (data ?? []).map((r: any) => r.organization_id);
    if (!ids.length) return { rows: [] };
    const [{ data: live }, { data: orgs }] = await Promise.all([
      db.from("org_twilio_credentials").select("organization_id").in("organization_id", ids),
      db.from("organizations").select("id, name").in("id", ids),
    ]);
    const sending = new Set((live ?? []).map((r: any) => r.organization_id));
    const names = new Map((orgs ?? []).map((o: any) => [o.id, o.name as string]));
    // Scrubbed again on the way out (#972 review): a reason or error saved
    // before scrub knew Twilio SIDs may still carry one.
    const { scrub } = await import("@/lib/twilio-provisioning.server");
    const clean = (v: string | null | undefined) => (v ? scrub(String(v)) : null);
    return {
      rows: sortTextingQueue(
        (data ?? [])
          // Already sending: no longer under review, nothing to do here.
          .filter((r: any) => !sending.has(r.organization_id))
          // A submit still running is nobody's to act on yet; one that died
          // partway is shown as stopped, as the owner's screen shows it.
          .filter((r: any) => r.status !== "submitting" || canSubmit("submitting", r.updated_at))
          .map((r: any): TextingReviewRow => ({
            organizationId: r.organization_id,
            businessName: names.get(r.organization_id) ?? r.legal_name ?? r.organization_id,
            legalName: r.legal_name ?? null,
            status: r.status === "submitting" ? "failed" : r.status,
            phoneNumber: r.phone_number ?? null,
            submittedAt: r.submitted_at ?? null,
            approvedAt: r.approved_at ?? null,
            opsApprovedAt: r.ops_approved_at ?? null,
            lastError:
              clean(r.last_error) ??
              (r.status === "submitting" ? "Setup stopped before it finished." : null),
            rejectionReason: clean(r.rejection_reason),
            rejectionCode: r.rejection_code ?? null,
            resubmitDeadline: r.resubmit_deadline ?? null,
          })),
      ),
    };
  });

export const activateTextingForOrg = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ organizationId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertPlatformAdmin(context.supabase, context.userId);
    const { opsActivateTexting, scrub } = await import("@/lib/twilio-provisioning.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { writeAuditRow } = await import("@/lib/platform-audit-write.server");
    const audit = (action: string, after: Record<string, unknown>) =>
      writeAuditRow(supabaseAdmin, {
        actorUserId: context.userId,
        organizationId: data.organizationId,
        action,
        before: { organization_id: data.organizationId },
        after,
      });
    try {
      const result = await opsActivateTexting(data.organizationId, context.userId);
      await audit("activate_texting", { status: result.status, live: result.live });
      return result;
    } catch (e) {
      const message = scrub((e as Error).message);
      await audit("activate_texting_failed", { error: message });
      throw new Error(message);
    }
  });
