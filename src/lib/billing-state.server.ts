// Canonical org billing state — every screen that renders "what plan is this
// org on" and "what's their status" MUST read from here so numbers agree.
//
// The band lookup is driven by the real platform_plans catalog (visible on
// /platform/plans), so if bands change in the DB every surface updates in one
// place.

import { sharedLookup } from "@/lib/caller-lookup.server";

/**
 * Period end for a Stripe subscription across API versions. Stripe's
 * 2025+ API (pinned by stripe v22) removed current_period_end from the
 * Subscription object — it now lives on each subscription ITEM. Reading
 * the top-level field returns undefined at runtime, which was silently
 * nulling stored renewal dates. Prefer the legacy field when present,
 * else the latest item period end.
 */
export function subscriptionPeriodEnd(sub: unknown): number | null {
  const s = sub as {
    current_period_end?: number | null;
    items?: { data?: Array<{ current_period_end?: number | null }> };
  };
  if (s.current_period_end) return s.current_period_end;
  const itemEnds = (s.items?.data ?? [])
    .map((i) => i.current_period_end)
    .filter((n): n is number => typeof n === "number" && n > 0);
  return itemEnds.length ? Math.max(...itemEnds) : null;
}

import { teamSizeRange } from "@/lib/team-size";
import { trialStateFor, type TrialPhase } from "@/lib/trial";
import { pageReadRefused } from "@/lib/portal-error";

const withMax = (p: PlanRow) => ({ ...p, max_team_size: p.max_team_size ?? null });

type PlanRow = {
  id: string;
  name: string;
  slug: string;
  client_limit_min: number | null;
  client_limit_max: number | null;
  price_cents: number | null;
  price_per_client_cents: number | null;
  included_seats: number | null;
  max_team_size?: number | null;
  price_per_seat_cents: number | null;
  stripe_price_id: string | null;
  is_free: boolean;
  sort_order: number | null;
};

type OrgRow = {
  id: string;
  name: string;
  active_client_count: number | null;
  billing_status: string | null;
  plan_status: string | null;
  plan_id: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  current_period_end: string | null;
  suspended_at: string | null;
  grace_expires_at: string | null;
  trial_ends_at?: string | null;
  created_at?: string | null;
};

export type BillingState = {
  orgId: string;
  orgName: string;
  activeClientCount: number;
  // The plan the org SHOULD be on for their current client count.
  requiredPlan: PlanRow | null;
  // The plan currently assigned in DB.
  currentPlan: PlanRow | null;
  // Preferred display: current if paid + healthy, else required.
  planName: string;
  planSlug: string | null;
  billingStatus: "free" | "trialing" | "active" | "past_due" | "grace" | "canceled" | "suspended";
  /**
   * The trial phase from trialStateFor, the same derivation the account lock
   * uses. `billingStatus` stays "trialing" after trial_ends_at passes (that is
   * plan_status, and it is left alone by design), so a screen that needs to
   * know whether the trial is still running reads this, not the status (#848).
   */
  trialPhase: TrialPhase;
  isPaidTier: boolean;
  priceCents: number | null;
  pricePerClientCents: number | null;
  includedSeats: number | null;
  /** "1–3 people", "16+ people": the plan's team-size range (NP-1). */
  teamSizeRange: string | null;
  pricePerSeatCents: number | null;
  monthlyEstimateCents: number | null; // final $ owed if per-client
  stripePriceId: string | null;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  currentPeriodEnd: string | null;
  suspendedAt: string | null;
  graceExpiresAt: string | null;
  // Free tier still applies while count ≤ freeLimit.
  freeLimit: number;
  needsUpgrade: boolean;
  overBandLimit: boolean;
  nextPlan: PlanRow | null;
};

const FREE_LIMIT = 3;

function planForClientCount(plans: PlanRow[], count: number): PlanRow | null {
  // Pick the smallest band whose [min,max] contains count.
  // Prefer non-free entries when count > FREE_LIMIT so "Free" and "Puppy" (both
  // 0–3) resolve deterministically: ≤3 → Free, >3 → first paid band.
  const sorted = [...plans].sort((a, b) => (a.sort_order ?? 999) - (b.sort_order ?? 999));
  if (count <= FREE_LIMIT) {
    return sorted.find((p) => p.is_free) ?? sorted[0] ?? null;
  }
  return (
    sorted.find(
      (p) =>
        !p.is_free &&
        (p.client_limit_min ?? 0) <= count &&
        (p.client_limit_max ?? Number.MAX_SAFE_INTEGER) >= count,
    ) ??
    sorted.find((p) => !p.is_free && p.client_limit_max == null) ??
    null
  );
}

function nextPlanAfter(plans: PlanRow[], current: PlanRow | null): PlanRow | null {
  if (!current) return null;
  const sorted = [...plans].sort((a, b) => (a.sort_order ?? 999) - (b.sort_order ?? 999));
  const idx = sorted.findIndex((p) => p.id === current.id);
  if (idx < 0) return null;
  return sorted.slice(idx + 1).find((p) => !p.is_free) ?? null;
}

/** Compute canonical billing state for a single org. Accepts an admin or
 *  authenticated Supabase client — reads are policy-safe for both. */
export async function getOrgBillingState(supabase: any, orgId: string): Promise<BillingState> {
  const [orgRes, plansRes] = await Promise.all([
    readOrgBillingRow(supabase, orgId),
    supabase
      .from("platform_plans")
      .select(
        "id, name, slug, client_limit_min, client_limit_max, price_cents, price_per_client_cents, included_seats, max_team_size, price_per_seat_cents, stripe_price_id, is_free, sort_order",
      )
      .eq("is_active", true)
      .order("sort_order", { ascending: true }),
  ]);
  if (orgRes.error) throw pageReadRefused(orgRes.error, "getOrgBillingState");
  if (plansRes.error) throw pageReadRefused(plansRes.error, "getOrgBillingState");
  return buildBillingState(orgRes.data as OrgRow, (plansRes.data ?? []) as PlanRow[]);
}

/**
 * The business's billing columns, one row. Shared within a request whose
 * handler opted in (src/lib/caller-lookup.server.ts, #900): the shell asks for
 * this row for the trial banner and again for the billing banner, and a cold
 * load used to read it twice. Not shared for a client nobody registered.
 */
type OrgRowClient = {
  from(table: "organizations"): {
    select(columns: string): {
      eq(
        column: "id",
        value: string,
      ): { single(): PromiseLike<{ data: OrgRow | null; error: { message: string } | null }> };
    };
  };
};

const BILLING_ROW_COLUMNS = [
  "id",
  "name",
  "active_client_count",
  "billing_status",
  "plan_status",
  "plan_id",
  "stripe_customer_id",
  "stripe_subscription_id",
  "current_period_end",
  "suspended_at",
  "grace_expires_at",
  "trial_ends_at",
  "created_at",
];

export function readOrgBillingRow(
  supabase: unknown,
  orgId: string,
): Promise<{ data: OrgRow | null; error: { message: string } | null }> {
  return sharedLookup(supabase, `org-billing-row:${orgId}`, async () => {
    // The row the shell's other parts also need, read once for all of them
    // when the request shares lookups (#900); otherwise, or if that read did
    // not work, the read below, as it always was.
    const { sharedOrgRow } = await import("@/lib/org-shared-row.server");
    const row = await sharedOrgRow(supabase, orgId);
    if (row) {
      const pick = (k: string) => row[k];
      return {
        data: Object.fromEntries(BILLING_ROW_COLUMNS.map((k) => [k, pick(k)])) as unknown as OrgRow,
        error: null,
      };
    }
    return await (supabase as OrgRowClient)
      .from("organizations")
      .select(
        "id, name, active_client_count, billing_status, plan_status, plan_id, stripe_customer_id, stripe_subscription_id, current_period_end, suspended_at, grace_expires_at, trial_ends_at, created_at",
      )
      .eq("id", orgId)
      .single();
  });
}

/** Bulk variant — one query for orgs + one for plans, then compute in memory. */
export async function getBulkOrgBillingState(
  supabase: any,
  orgIds: string[] | null = null,
): Promise<Map<string, BillingState>> {
  const [orgsRes, plansRes] = await Promise.all([
    (async () => {
      let q = supabase
        .from("organizations")
        .select(
          "id, name, active_client_count, billing_status, plan_status, plan_id, stripe_customer_id, stripe_subscription_id, current_period_end, suspended_at, grace_expires_at, trial_ends_at, created_at",
        );
      if (orgIds) q = q.in("id", orgIds);
      return q;
    })(),
    supabase
      .from("platform_plans")
      .select(
        "id, name, slug, client_limit_min, client_limit_max, price_cents, price_per_client_cents, included_seats, max_team_size, price_per_seat_cents, stripe_price_id, is_free, sort_order",
      )
      .eq("is_active", true)
      .order("sort_order", { ascending: true }),
  ]);
  if (orgsRes.error) throw pageReadRefused(orgsRes.error, "getBulkOrgBillingState");
  if (plansRes.error) throw pageReadRefused(plansRes.error, "getBulkOrgBillingState");
  const plans = (plansRes.data ?? []) as PlanRow[];
  const out = new Map<string, BillingState>();
  for (const o of (orgsRes.data ?? []) as OrgRow[]) {
    out.set(o.id, buildBillingState(o, plans));
  }
  return out;
}

function buildBillingState(o: OrgRow, plans: PlanRow[]): BillingState {
  const count = o.active_client_count ?? 0;
  const required = planForClientCount(plans, count);
  const current = o.plan_id ? (plans.find((p) => p.id === o.plan_id) ?? null) : null;

  // Reconcile status. Prefer explicit terminal states, fall back to derived.
  const raw = (o.plan_status || o.billing_status || "").toLowerCase();
  let status: BillingState["billingStatus"];
  if (o.suspended_at) status = "suspended";
  else if (raw === "canceled") status = "canceled";
  else if (raw === "past_due") status = "past_due";
  else if (raw === "grace") status = "grace";
  else if (raw === "active" || o.stripe_subscription_id) status = "active";
  else if (raw === "trialing") status = "trialing";
  else status = "free";

  const isPaidTier = status === "active" || status === "past_due" || status === "grace";
  const displayPlan = isPaidTier && current ? current : (current ?? required);

  // Effective $ for the display plan.
  const priceCents = displayPlan?.price_cents ?? null;
  const perClientCents = displayPlan?.price_per_client_cents ?? null;
  const monthlyEstimateCents =
    priceCents ?? (perClientCents != null ? perClientCents * count : null);

  // The pricing model prices by employee, not customer count — customers are
  // unlimited on every plan (finding #6/#23). So there is no client-count
  // "over the limit" state and no client-count-driven upgrade prompt.
  const overBandLimit = false;
  const needsUpgrade = false;

  return {
    orgId: o.id,
    orgName: o.name,
    activeClientCount: count,
    requiredPlan: required,
    currentPlan: current,
    planName: displayPlan?.name ?? "Free",
    planSlug: displayPlan?.slug ?? null,
    billingStatus: status,
    trialPhase: trialStateFor({
      planStatus: o.plan_status,
      billingStatus: o.billing_status,
      trialEndsAt: o.trial_ends_at ?? null,
      hasSubscription: !!o.stripe_subscription_id,
      createdAt: o.created_at ?? null,
    }).phase,
    isPaidTier,
    priceCents,
    pricePerClientCents: perClientCents,
    includedSeats: displayPlan?.included_seats ?? null,
    teamSizeRange:
      displayPlan && displayPlan.included_seats != null
        ? teamSizeRange(withMax(displayPlan), plans.map(withMax))
        : null,
    pricePerSeatCents: displayPlan?.price_per_seat_cents ?? null,
    monthlyEstimateCents,
    stripePriceId: displayPlan?.stripe_price_id ?? null,
    stripeCustomerId: o.stripe_customer_id,
    stripeSubscriptionId: o.stripe_subscription_id,
    currentPeriodEnd: o.current_period_end,
    suspendedAt: o.suspended_at,
    graceExpiresAt: o.grace_expires_at,
    freeLimit: FREE_LIMIT,
    needsUpgrade,
    overBandLimit,
    nextPlan: nextPlanAfter(plans, displayPlan),
  };
}
