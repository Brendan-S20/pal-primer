// Pure helpers for the read-only Stripe card on Platform Admin > Tenant.
// No I/O, no secrets: everything here takes plain values and returns plain values.

export type StripeMode = "live" | "test" | "unknown";

/** Mode of a Stripe secret key, from its prefix only. Never returns the key. */
export function keyMode(secret: string | undefined | null): StripeMode {
  if (!secret) return "unknown";
  if (/^(sk|rk)_live_/.test(secret)) return "live";
  if (/^(sk|rk)_test_/.test(secret)) return "test";
  return "unknown";
}

export function dashboardUrl(
  kind: "subscription" | "customer" | "account",
  id: string,
  mode: StripeMode,
): string {
  const base = mode === "test" ? "https://dashboard.stripe.com/test" : "https://dashboard.stripe.com";
  const path = kind === "subscription" ? "subscriptions" : kind === "customer" ? "customers" : "connect/accounts";
  return `${base}/${path}/${encodeURIComponent(id)}`;
}

/** Stripe ids must look like <prefix>_<token>. Catches pasted or truncated values. */
export function idLooksValid(kind: "subscription" | "customer" | "account", id: string): boolean {
  const prefix = kind === "subscription" ? "sub_" : kind === "customer" ? "cus_" : "acct_";
  return id.startsWith(prefix) && /^[A-Za-z0-9_]{8,}$/.test(id);
}

/**
 * A plain-words reason for a failed Stripe call. Deliberately ignores the
 * error's own message: Stripe's "Invalid API Key provided: sk_live_****abcd"
 * carries part of a key, and nothing from it may reach the browser.
 */
export function describeStripeError(e: unknown): { reason: string; code: string | null } {
  const err = (e ?? {}) as { code?: unknown; type?: unknown; statusCode?: unknown };
  const code = typeof err.code === "string" ? err.code : null;
  const type = typeof err.type === "string" ? err.type : null;
  if (code === "resource_missing") {
    return { reason: "Stripe has no record of this id for the key the server is using. Wrong mode (live vs test) or a different Stripe account.", code };
  }
  if (type === "StripeAuthenticationError" || code === "api_key_expired" || err.statusCode === 401) {
    return { reason: "Stripe rejected the server's API key.", code };
  }
  if (type === "StripePermissionError" || err.statusCode === 403) {
    return { reason: "The server's Stripe key is not allowed to read this object (restricted key or another account).", code };
  }
  if (type === "StripeRateLimitError" || err.statusCode === 429) {
    return { reason: "Stripe rate-limited the request. Try again shortly.", code };
  }
  if (type === "StripeConnectionError") return { reason: "Could not reach Stripe.", code };
  return { reason: `Stripe returned an error${code ? ` (${code})` : ""}.`, code };
}

export type SubscriptionSummary = {
  id: string;
  status: string;
  livemode: boolean | null;
  current_period_end: string | null;
  trial_end: string | null;
  cancel_at_period_end: boolean;
  latest_invoice_status: string | null;
  amount_past_due_cents: number;
  currency: string | null;
};

const iso = (secs: unknown): string | null =>
  typeof secs === "number" && Number.isFinite(secs) ? new Date(secs * 1000).toISOString() : null;

/** Newer API versions moved current_period_end onto the items; read either. */
export function summarizeSubscription(sub: any, nowMs: number = Date.now()): SubscriptionSummary {
  const item = sub?.items?.data?.[0];
  const inv = sub?.latest_invoice && typeof sub.latest_invoice === "object" ? sub.latest_invoice : null;
  const invStatus: string | null = inv?.status ?? null;
  const dueMs = typeof inv?.due_date === "number" ? inv.due_date * 1000 : null;
  const overdue = invStatus === "open" && (sub?.status === "past_due" || (dueMs !== null && dueMs < nowMs));
  const remaining = typeof inv?.amount_remaining === "number" ? inv.amount_remaining : 0;
  return {
    id: String(sub?.id ?? ""),
    status: String(sub?.status ?? "unknown"),
    livemode: typeof sub?.livemode === "boolean" ? sub.livemode : null,
    current_period_end: iso(sub?.current_period_end ?? item?.current_period_end),
    trial_end: iso(sub?.trial_end),
    cancel_at_period_end: sub?.cancel_at_period_end === true,
    latest_invoice_status: invStatus,
    amount_past_due_cents: overdue ? remaining : 0,
    currency: typeof sub?.currency === "string" ? sub.currency : null,
  };
}

export type ConnectSummary = {
  id: string;
  livemode: boolean | null;
  charges_enabled: boolean;
  payouts_enabled: boolean;
  details_submitted: boolean;
  disabled_reason: string | null;
  requirements_due: string[];
};

export function summarizeConnectAccount(acct: any): ConnectSummary {
  const req = acct?.requirements ?? {};
  const due = [
    ...(Array.isArray(req.past_due) ? req.past_due : []),
    ...(Array.isArray(req.currently_due) ? req.currently_due : []),
  ].filter((x): x is string => typeof x === "string");
  return {
    id: String(acct?.id ?? ""),
    livemode: typeof acct?.livemode === "boolean" ? acct.livemode : null,
    charges_enabled: acct?.charges_enabled === true,
    payouts_enabled: acct?.payouts_enabled === true,
    details_submitted: acct?.details_submitted === true,
    disabled_reason: typeof req.disabled_reason === "string" ? req.disabled_reason : null,
    requirements_due: Array.from(new Set(due)),
  };
}

/** Says when an object's own livemode disagrees with the key the server used. */
export function modeMismatch(keyMd: StripeMode, objectLivemode: boolean | null): string | null {
  if (keyMd === "unknown" || objectLivemode === null) return null;
  const objMode: StripeMode = objectLivemode ? "live" : "test";
  return objMode === keyMd ? null : `Stripe says this is a ${objMode}-mode object but the server key is ${keyMd}-mode.`;
}
