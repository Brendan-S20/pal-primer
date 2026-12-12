import { createServerFn } from "@tanstack/react-start";
import { writeNotSaved, readRefused } from "@/lib/error-tag";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { accessNotChecked } from "@/lib/admin-load-error";

// Feature 2 (platform side): the operational backbone for the Phase-1 manual
// payout process — who referred whom, conversion status, reward owed, payout
// bookkeeping, and the program's tunable settings.

async function assertPlatformAdmin(supabase: any, userId: string) {
  const { data, error } = await supabase.rpc("is_platform_admin", { _user_id: userId });
  if (error) throw accessNotChecked(error, "platform-referrals");
  if (!data) throw new Error("Forbidden");
}

async function audit(
  supabaseAdmin: any,
  actor_user_id: string,
  organization_id: string | null,
  action: string,
  before_json: any,
  after_json: any,
) {
  try {
    await supabaseAdmin.from("platform_admin_audit").insert({
      actor_user_id,
      organization_id,
      action,
      before_json,
      after_json,
    });
  } catch {
    /* ignore */
  }
}

// The reader `organizations.signup_utm` never had. See
// signup-attribution.report.ts for why this is a reader rather than a deletion.
export const getSignupAttribution = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertPlatformAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Service-role: this reads across every tenant, which is the whole point of
    // a platform acquisition view and is precisely what RLS forbids.
    //
    // Paged, because PostgREST silently caps an un-ranged select at 1000 rows
    // (BUG-23) — and a signup report that quietly stops counting after a
    // thousand tenants would understate exactly the campaigns that worked.
    const { fetchAllPages } = await import("@/lib/supabase-paging.server");
    const rows = await fetchAllPages<any>((a, b) =>
      (supabaseAdmin as any)
        .from("organizations")
        .select("id, signup_utm, plan_status")
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .order("id")
        .range(a, b),
    );

    const { groupByUtm, hasAnyAttribution, orgHasConverted, UTM_KEYS } = await import(
      "@/lib/signup-attribution.report"
    );
    const orgs = (rows ?? []).map((o: any) => ({
      signup_utm: (o.signup_utm as Record<string, unknown> | null) ?? null,
      converted: orgHasConverted(o.plan_status),
    }));

    return {
      totalOrgs: orgs.length,
      anyAttribution: hasAnyAttribution(orgs),
      byKey: Object.fromEntries(UTM_KEYS.map((k) => [k, groupByUtm(orgs, k)])),
    };
  });

export type PlatformReferralRow = {
  id: string;
  referrer_org_id: string;
  referrer_org_name: string;
  referred_org_id: string;
  referred_org_name: string;
  referred_plan_status: string | null;
  code_used: string;
  status: string;
  flagged: boolean;
  flag_reason: string | null;
  converted_at: string | null;
  first_payment_cents: number | null;
  reward_percent: number | null;
  reward_cents: number | null;
  eligible_at: string | null;
  paid_at: string | null;
  paid_note: string | null;
  created_at: string;
};

export type ReferralSettings = {
  reward_percent: number;
  holding_days: number;
  volume_flag_threshold: number;
};

export const listPlatformReferrals = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(
    async ({
      context,
    }): Promise<{ referrals: PlatformReferralRow[]; settings: ReferralSettings }> => {
      await assertPlatformAdmin(context.supabase, context.userId);
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

      const [refRes, settingsRes] = await Promise.all([
        supabaseAdmin
          .from("tenant_referrals")
          .select("*")
          .order("created_at", { ascending: false }),
        supabaseAdmin
          .from("platform_referral_settings")
          .select("reward_percent, holding_days, volume_flag_threshold")
          .maybeSingle(),
      ]);
      if (refRes.error) throw readRefused(refRes.error, "listPlatformReferrals");

      const rows = refRes.data ?? [];
      const orgIds = [...new Set(rows.flatMap((r: any) => [r.referrer_org_id, r.referred_org_id]))];
      const { data: orgs } = orgIds.length
        ? await supabaseAdmin.from("organizations").select("id, name, plan_status").in("id", orgIds)
        : { data: [] as any[] };
      const orgById = new Map((orgs ?? []).map((o: any) => [o.id, o]));

      return {
        referrals: rows.map((r: any) => ({
          ...r,
          referrer_org_name: orgById.get(r.referrer_org_id)?.name ?? "(deleted)",
          referred_org_name: orgById.get(r.referred_org_id)?.name ?? "(deleted)",
          referred_plan_status: orgById.get(r.referred_org_id)?.plan_status ?? null,
        })),
        settings: {
          reward_percent: Number(settingsRes.data?.reward_percent ?? 20),
          holding_days: Number(settingsRes.data?.holding_days ?? 45),
          volume_flag_threshold: Number(settingsRes.data?.volume_flag_threshold ?? 5),
        },
      };
    },
  );

export const updateReferralSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        rewardPercent: z.number().min(0).max(100),
        holdingDays: z.number().int().min(0).max(365),
        volumeFlagThreshold: z.number().int().min(1).max(1000),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertPlatformAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: before } = await supabaseAdmin
      .from("platform_referral_settings")
      .select("*")
      .maybeSingle();
    const { error } = await supabaseAdmin
      .from("platform_referral_settings")
      .update({
        reward_percent: data.rewardPercent,
        holding_days: data.holdingDays,
        volume_flag_threshold: data.volumeFlagThreshold,
        updated_at: new Date().toISOString(),
      })
      .eq("id", true);
    if (error) throw writeNotSaved(error, "updateReferralSettings");
    await audit(supabaseAdmin, context.userId, null, "referral_settings_update", before, data);
    return { ok: true };
  });

const referralActionSchema = z.object({
  referralId: z.string().uuid(),
  action: z.enum(["mark_paid", "reject", "unflag"]),
  note: z.string().max(500).optional(),
});

export const actOnReferral = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => referralActionSchema.parse(d))
  .handler(async ({ data, context }) => {
    await assertPlatformAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: before, error: readErr } = await supabaseAdmin
      .from("tenant_referrals")
      .select("*")
      .eq("id", data.referralId)
      .maybeSingle();
    if (readErr) throw writeNotSaved(readErr, "actOnReferral");
    if (!before) throw new Error("Referral not found");

    const nowIso = new Date().toISOString();
    let patch: {
      status?: string;
      paid_at?: string;
      paid_note?: string | null;
      flag_reason?: string | null;
      flagged?: boolean;
      updated_at: string;
    };
    if (data.action === "mark_paid") {
      if (before.status !== "converted")
        throw new Error("Only converted referrals can be marked paid");
      // Enforce payout gates server-side, not just via the disabled button:
      // flags must be cleared and the holding window elapsed first.
      if (before.flagged) throw new Error("This referral is flagged for review. Clear the flag first.");
      if (!before.eligible_at || new Date(before.eligible_at) > new Date()) {
        throw new Error("The holding period hasn't elapsed yet.");
      }
      patch = { status: "paid", paid_at: nowIso, paid_note: data.note ?? null, updated_at: nowIso };
    } else if (data.action === "reject") {
      if (before.status === "paid") throw new Error("Already paid; can't reject");
      patch = {
        status: "rejected",
        flag_reason: data.note ?? before.flag_reason,
        updated_at: nowIso,
      };
    } else {
      patch = { flagged: false, flag_reason: null, updated_at: nowIso };
    }

    // Optimistic concurrency: only apply if the row is still in the state we
    // decided on, so two admins acting at once can't pay-then-reject.
    const { data: updated, error } = await supabaseAdmin
      .from("tenant_referrals")
      .update(patch)
      .eq("id", data.referralId)
      .eq("status", before.status)
      .select("id");
    if (error) throw writeNotSaved(error, "actOnReferral");
    if (!updated?.length) {
      throw new Error("This referral changed while you were looking at it. Refresh and retry.");
    }
    await audit(
      supabaseAdmin,
      context.userId,
      before.referrer_org_id,
      `referral_${data.action}`,
      before,
      patch,
    );
    return { ok: true };
  });
