// Read-only texting facts for one tenant, for Platform Admin only (#1129).
// No writes, no Twilio calls, and never a SID, token, EIN or message body:
// "has credentials" is a yes/no, and the registration text is scrubbed.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  managedTextingState,
  MANAGED_TEXTING_SLUG,
  type ManagedTextingState,
} from "@/lib/managed-texting";
import type { RegistrationStatus } from "@/lib/texting-registration";
import { plainOnFailure, TEXTING_LOAD_FAILED, accessNotChecked } from "@/lib/admin-load-error";
import { readRefused } from "@/lib/error-tag";

async function assertPlatformAdmin(supabase: any, userId: string) {
  const { data, error } = await supabase.rpc("is_platform_admin", { _user_id: userId });
  if (error) throw accessNotChecked(error, "platform-tenant-texting");
  if (!data) throw new Error("Forbidden");
}

export type TenantTexting = {
  /** Same state every other texting screen shows. */
  state: ManagedTextingState;
  addon_held: boolean;
  has_credentials: boolean;
  from_number: string | null;
  registration: null | {
    status: RegistrationStatus;
    rejection_reason: string | null;
    rejection_code: string | null;
    resubmit_deadline: string | null;
    last_error: string | null;
    submitted_at: string | null;
    updated_at: string | null;
  };
  sms_30d: { sent: number; failed: number };
};

const DAY_MS = 86_400_000;

export const getTenantTexting = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ organization_id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }): Promise<TenantTexting> =>
    plainOnFailure("getTenantTexting", TEXTING_LOAD_FAILED, async () => {
    await assertPlatformAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const db = supabaseAdmin as any;
    const orgId = data.organization_id;
    const since = new Date(Date.now() - 30 * DAY_MS).toISOString();

    const { data: org, error: orgErr } = await db
      .from("organizations")
      .select("id")
      .eq("id", orgId)
      .maybeSingle();
    if (orgErr) throw readRefused(orgErr, "getTenantTexting");
    if (!org) throw new Error("Tenant not found");

    const count = (statuses: string[]) =>
      db
        .from("messages")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", orgId)
        .eq("direction", "outbound")
        .in("status", statuses)
        .gte("created_at", since);

    const [reg, creds, addon, sent, failed] = await Promise.all([
      db
        .from("org_texting_registrations")
        .select(
          "status, rejection_reason, rejection_code, resubmit_deadline, last_error, submitted_at, updated_at",
        )
        .eq("organization_id", orgId)
        .maybeSingle(),
      db
        .from("org_twilio_credentials")
        .select("sms_from_number")
        .eq("organization_id", orgId)
        .maybeSingle(),
      db.from("platform_addons").select("id").eq("slug", MANAGED_TEXTING_SLUG).maybeSingle(),
      count(["sent", "delivered"]),
      count(["failed"]),
    ]);
    for (const r of [reg, creds, addon, sent, failed])
      if (r.error) throw readRefused(r.error, "getTenantTexting");

    let addonHeld = false;
    if (addon.data?.id) {
      const held = await db
        .from("org_platform_addons")
        .select("addon_id")
        .eq("organization_id", orgId)
        .eq("addon_id", addon.data.id)
        .eq("status", "active")
        .maybeSingle();
      if (held.error) throw readRefused(held.error, "getTenantTexting");
      addonHeld = Boolean(held.data);
    }

    const { scrub } = await import("@/lib/twilio-provisioning.server");
    const clean = (v: unknown) => (v ? scrub(String(v)) : null);
    const r = reg.data as any;
    const hasCreds = Boolean(creds.data);
    return {
      state: managedTextingState({
        subscribed: addonHeld,
        live: hasCreds,
        registrationStatus: r?.status ?? null,
        registrationUpdatedAt: r?.updated_at ?? null,
      }),
      addon_held: addonHeld,
      has_credentials: hasCreds,
      from_number: (creds.data as any)?.sms_from_number ?? null,
      registration: r
        ? {
            status: r.status,
            rejection_reason: clean(r.rejection_reason),
            rejection_code: r.rejection_code ?? null,
            resubmit_deadline: r.resubmit_deadline ?? null,
            last_error: clean(r.last_error),
            submitted_at: r.submitted_at ?? null,
            updated_at: r.updated_at ?? null,
          }
        : null,
      sms_30d: { sent: sent.count ?? 0, failed: failed.count ?? 0 },
    };
    }));
