// Server-side loader for the authoritative platform SaaS metrics. Reads every
// live org + its plan once (platform-admin elevated read, legitimate cross-org)
// and hands the rows to the pure `computePlatformSaasMetrics` so Overview and
// Revenue share one number. Callers must have already asserted platform-admin.

import {
  computePlatformSaasMetrics,
  type OrgForMrr,
  type PlanForMrr,
  type AddonForMrr,
  type PlatformSaasMetrics,
} from "@/lib/platform-metrics";
import { pageReadRefused } from "@/lib/portal-error";

export async function fetchPlatformSaasMetrics(
  supabaseAdmin: any,
): Promise<PlatformSaasMetrics> {
  const { data: orgs, error } = await supabaseAdmin
    .from("organizations")
    .select("id, name, billing_status, active_seat_count, plan_id, is_comped")
    .is("deleted_at", null);
  if (error) throw pageReadRefused(error, "fetchPlatformSaasMetrics");

  const planIds = Array.from(
    new Set((orgs ?? []).map((o: any) => o.plan_id).filter(Boolean)),
  ) as string[];

  const planMap = new Map<string, PlanForMrr>();
  if (planIds.length) {
    const { data: plans, error: pErr } = await supabaseAdmin
      .from("platform_plans")
      .select(
        "id, slug, name, price_cents, annual_price_cents, interval, included_seats, price_per_seat_cents, is_free",
      )
      .in("id", planIds);
    if (pErr) throw pageReadRefused(pErr, "fetchPlatformSaasMetrics");
    for (const p of plans ?? []) {
      planMap.set(p.id, {
        slug: p.slug ?? null,
        name: p.name ?? null,
        price_cents: p.price_cents ?? null,
        annual_price_cents: p.annual_price_cents ?? null,
        interval: p.interval ?? null,
        included_seats: p.included_seats ?? null,
        price_per_seat_cents: p.price_per_seat_cents ?? null,
        is_free: p.is_free ?? null,
      });
    }
  }

  // BUG-11: recurring add-ons are SaaS revenue the tenant pays HoundStack, and
  // were missing from MRR entirely — the console showed $449 for a tenant whose
  // subscription bills $527. Loaded here alongside the plans so the pure
  // computation still receives everything it needs in one shape.
  const addonsByOrg = new Map<string, AddonForMrr[]>();
  const { data: orgAddons, error: aErr } = await supabaseAdmin
    .from("org_platform_addons")
    .select("organization_id, status, platform_addons(price_cents, billing_interval)")
    .eq("status", "active");
  if (aErr) throw pageReadRefused(aErr, "fetchPlatformSaasMetrics");
  for (const row of orgAddons ?? []) {
    // PostgREST returns the embedded row as an object or a single-element array
    // depending on how it infers the relationship; normalize both.
    const a: any = Array.isArray(row.platform_addons) ? row.platform_addons[0] : row.platform_addons;
    if (!a) continue;
    const list = addonsByOrg.get(row.organization_id) ?? [];
    list.push({
      status: row.status ?? null,
      price_cents: a.price_cents ?? null,
      billing_interval: a.billing_interval ?? null,
    });
    addonsByOrg.set(row.organization_id, list);
  }

  const rows: OrgForMrr[] = (orgs ?? []).map((o: any) => ({
    id: o.id,
    name: o.name,
    billing_status: o.billing_status ?? null,
    active_seat_count: o.active_seat_count ?? null,
    plan: o.plan_id ? planMap.get(o.plan_id) ?? null : null,
    addons: addonsByOrg.get(o.id) ?? null,
    // The demo org carries the top plan and every add-on and pays for none of
    // it. Without this it is billing_status 'active' like any customer, and its
    // add-ons alone would report $126/month of revenue nobody sends us.
    is_comped: o.is_comped ?? false,
  }));

  return computePlatformSaasMetrics(rows);
}
