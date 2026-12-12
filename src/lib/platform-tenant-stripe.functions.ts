// Read-only Stripe facts for one tenant, for Platform Admin only.
// Never writes to Stripe or the database, and never returns a key or card data.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  keyMode, dashboardUrl, idLooksValid, describeStripeError, modeMismatch,
  summarizeSubscription, summarizeConnectAccount,
  type StripeMode, type SubscriptionSummary, type ConnectSummary,
} from "@/lib/platform-tenant-stripe";
import { plainOnFailure, STRIPE_LOAD_FAILED, accessNotChecked } from "@/lib/admin-load-error";
import { readRefused } from "@/lib/error-tag";

async function assertPlatformAdmin(supabase: any, userId: string) {
  const { data, error } = await supabase.rpc("is_platform_admin", { _user_id: userId });
  if (error) throw accessNotChecked(error, "platform-tenant-stripe");
  if (!data) throw new Error("Forbidden");
}

export type StripeSection<T> =
  | { state: "none" }
  | { state: "ok"; live: T; mode_note: string | null; dashboard_url: string }
  | { state: "error"; reason: string; code: string | null; id_note: string | null; dashboard_url: string | null };

export type TenantStripe = {
  stored: {
    stripe_customer_id: string | null;
    stripe_subscription_id: string | null;
    stripe_connect_account_id: string | null;
    stripe_connect_status: string | null;
    stripe_connect_charges_enabled: boolean | null;
    stripe_connect_connected_at: string | null;
    stripe_merchant_region: string | null;
    trial_ends_at: string | null;
    current_period_end: string | null;
    plan_status: string | null;
    billing_status: string | null;
    is_comped: boolean | null;
    billing_tier: string | null;
  };
  billing_key_mode: StripeMode;
  connect_key_mode: StripeMode;
  customer: StripeSection<{ id: string; livemode: boolean | null }>;
  subscription: StripeSection<SubscriptionSummary>;
  connect: StripeSection<ConnectSummary>;
};

const COLS =
  "stripe_customer_id, stripe_subscription_id, stripe_connect_account_id, stripe_connect_status, stripe_connect_charges_enabled, stripe_connect_connected_at, stripe_merchant_region, trial_ends_at, current_period_end, plan_status, billing_status, is_comped, billing_tier";

export const getTenantStripe = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ organization_id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }): Promise<TenantStripe> =>
    plainOnFailure("getTenantStripe", STRIPE_LOAD_FAILED, async () => {
    await assertPlatformAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: org, error } = await supabaseAdmin
      .from("organizations").select(COLS).eq("id", data.organization_id).maybeSingle();
    if (error) throw readRefused(error, "getTenantStripe");
    if (!org) throw new Error("Tenant not found");
    const o = org as Record<string, any>;
    const stored: TenantStripe["stored"] = {
      stripe_customer_id: o.stripe_customer_id ?? null,
      stripe_subscription_id: o.stripe_subscription_id ?? null,
      stripe_connect_account_id: o.stripe_connect_account_id ?? null,
      stripe_connect_status: o.stripe_connect_status ?? null,
      stripe_connect_charges_enabled: o.stripe_connect_charges_enabled ?? null,
      stripe_connect_connected_at: o.stripe_connect_connected_at ?? null,
      stripe_merchant_region: o.stripe_merchant_region ?? null,
      trial_ends_at: o.trial_ends_at ?? null,
      current_period_end: o.current_period_end ?? null,
      plan_status: o.plan_status ?? null,
      billing_status: o.billing_status ?? null,
      is_comped: o.is_comped ?? null,
      billing_tier: o.billing_tier ?? null,
    };

    const billingSecret = process.env.PLATFORM_STRIPE_SECRET_KEY ?? process.env.STRIPE_SECRET_KEY;
    const connectSecretKey = process.env.STRIPE_CONNECT_SECRET_KEY;
    const bMode = keyMode(billingSecret);
    const cMode = keyMode(connectSecretKey);
    const { makeStripe } = await import("@/lib/stripe-client.server");

    const failure = (e: unknown, id: string, kind: "subscription" | "customer" | "account", mode: StripeMode) => {
      const d = describeStripeError(e);
      return {
        state: "error" as const, reason: d.reason, code: d.code,
        id_note: idLooksValid(kind, id) ? null : "The stored id does not look like a Stripe id.",
        dashboard_url: dashboardUrl(kind, id, mode),
      };
    };
    const noKey = (id: string, kind: "subscription" | "customer" | "account", name: string, mode: StripeMode) => ({
      state: "error" as const, reason: `${name} is not set on the server.`, code: null, id_note: null,
      dashboard_url: dashboardUrl(kind, id, mode),
    });

    // Subscription side (SaaS billing Stripe account).
    let customer: TenantStripe["customer"] = { state: "none" };
    let subscription: TenantStripe["subscription"] = { state: "none" };
    if (billingSecret) {
      const stripe = await makeStripe(billingSecret);
      const cid = stored.stripe_customer_id;
      const sid = stored.stripe_subscription_id;
      if (cid) {
        try {
          const c = await stripe.customers.retrieve(cid);
          customer = {
            state: "ok", live: { id: c.id, livemode: (c as any).livemode ?? null },
            mode_note: modeMismatch(bMode, (c as any).livemode ?? null),
            dashboard_url: dashboardUrl("customer", cid, bMode),
          };
        } catch (e) { customer = failure(e, cid, "customer", bMode); }
      }
      if (sid) {
        try {
          const s = await stripe.subscriptions.retrieve(sid, { expand: ["latest_invoice"] });
          const live = summarizeSubscription(s);
          subscription = {
            state: "ok", live, mode_note: modeMismatch(bMode, live.livemode),
            dashboard_url: dashboardUrl("subscription", sid, bMode),
          };
        } catch (e) { subscription = failure(e, sid, "subscription", bMode); }
      } else if (cid && customer.state === "ok") {
        // No stored subscription id: ask Stripe whether the customer has one anyway.
        try {
          const list = await stripe.subscriptions.list({ customer: cid, status: "all", limit: 1, expand: ["data.latest_invoice"] });
          const s = list.data[0];
          if (s) {
            const live = summarizeSubscription(s);
            subscription = {
              state: "ok", live, mode_note: "Stripe has this subscription under the stored billing ID, but the organization row has no subscription id.",
              dashboard_url: dashboardUrl("subscription", live.id, bMode),
            };
          }
        } catch (e) { subscription = failure(e, cid, "customer", bMode); }
      }
    } else if (stored.stripe_customer_id || stored.stripe_subscription_id) {
      if (stored.stripe_customer_id) customer = noKey(stored.stripe_customer_id, "customer", "STRIPE_SECRET_KEY", bMode);
      if (stored.stripe_subscription_id) subscription = noKey(stored.stripe_subscription_id, "subscription", "STRIPE_SECRET_KEY", bMode);
    }

    // Connect side (the Connect platform Stripe account, a different key).
    let connect: TenantStripe["connect"] = { state: "none" };
    const aid = stored.stripe_connect_account_id;
    if (aid) {
      if (!connectSecretKey) {
        connect = noKey(aid, "account", "STRIPE_CONNECT_SECRET_KEY", cMode);
      } else {
        try {
          const stripe = await makeStripe(connectSecretKey);
          const a = await stripe.accounts.retrieve(aid);
          const live = summarizeConnectAccount(a);
          connect = {
            state: "ok", live, mode_note: modeMismatch(cMode, live.livemode),
            dashboard_url: dashboardUrl("account", aid, cMode),
          };
        } catch (e) { connect = failure(e, aid, "account", cMode); }
      }
    }

    return { stored, billing_key_mode: bMode, connect_key_mode: cMode, customer, subscription, connect };
    }));
