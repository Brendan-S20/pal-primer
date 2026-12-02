import { describe, expect, it } from "vitest";
import {
  keyMode, dashboardUrl, idLooksValid, describeStripeError, modeMismatch,
  summarizeSubscription, summarizeConnectAccount,
} from "@/lib/platform-tenant-stripe";

describe("keyMode", () => {
  it("reads mode from the prefix only", () => {
    expect(keyMode("sk_live_abc")).toBe("live");
    expect(keyMode("rk_test_abc")).toBe("test");
    expect(keyMode("whsec_x")).toBe("unknown");
    expect(keyMode(undefined)).toBe("unknown");
  });
});

describe("dashboardUrl", () => {
  it("adds /test only in test mode and encodes the id", () => {
    expect(dashboardUrl("subscription", "sub_1", "live")).toBe("https://dashboard.stripe.com/subscriptions/sub_1");
    expect(dashboardUrl("account", "acct_1", "test")).toBe("https://dashboard.stripe.com/test/connect/accounts/acct_1");
    expect(dashboardUrl("customer", "a/b", "live")).toContain("a%2Fb");
  });
});

describe("idLooksValid", () => {
  it("checks prefix and shape", () => {
    expect(idLooksValid("customer", "cus_ABC12345")).toBe(true);
    expect(idLooksValid("customer", "sub_ABC12345")).toBe(false);
    expect(idLooksValid("account", "acct_1")).toBe(false);
  });
});

describe("describeStripeError", () => {
  it("never echoes Stripe's own message (it can hold part of a key)", () => {
    const r = describeStripeError({ type: "StripeAuthenticationError", message: "Invalid API Key provided: sk_live_****abcd" });
    expect(r.reason).not.toContain("sk_live");
    expect(r.reason).toMatch(/rejected/);
  });
  it("explains a missing resource as a mode or account mismatch", () => {
    expect(describeStripeError({ code: "resource_missing" }).reason).toMatch(/live vs test/);
  });
  it("copes with non-errors", () => {
    expect(describeStripeError(null).reason).toMatch(/error/);
  });
});

describe("summarizeSubscription", () => {
  const now = Date.parse("2026-12-02T00:00:00Z");
  it("reads period end from items on newer API versions", () => {
    const s = summarizeSubscription({ id: "sub_1", status: "active", items: { data: [{ current_period_end: 1796000000 }] }, trial_end: null }, now);
    expect(s.current_period_end).toBe(new Date(1796000000 * 1000).toISOString());
    expect(s.trial_end).toBeNull();
    expect(s.amount_past_due_cents).toBe(0);
  });
  it("reports the amount past due for an overdue open invoice", () => {
    const s = summarizeSubscription({ id: "sub_1", status: "past_due", cancel_at_period_end: true, currency: "usd",
      latest_invoice: { status: "open", amount_remaining: 4900, due_date: 1 } }, now);
    expect(s.amount_past_due_cents).toBe(4900);
    expect(s.cancel_at_period_end).toBe(true);
    expect(s.latest_invoice_status).toBe("open");
  });
  it("does not call a paid invoice past due", () => {
    expect(summarizeSubscription({ id: "s", status: "active", latest_invoice: { status: "paid", amount_remaining: 0 } }, now).amount_past_due_cents).toBe(0);
  });
  it("survives an unexpanded invoice id", () => {
    expect(summarizeSubscription({ id: "s", status: "active", latest_invoice: "in_1" }, now).latest_invoice_status).toBeNull();
  });
});

describe("summarizeConnectAccount", () => {
  it("merges past_due and currently_due without duplicates", () => {
    const c = summarizeConnectAccount({ id: "acct_1", charges_enabled: true, requirements: { past_due: ["a"], currently_due: ["a", "b"], disabled_reason: null } });
    expect(c.requirements_due).toEqual(["a", "b"]);
    expect(c.charges_enabled).toBe(true);
    expect(c.payouts_enabled).toBe(false);
  });
});

describe("modeMismatch", () => {
  it("flags only a real disagreement", () => {
    expect(modeMismatch("live", false)).toMatch(/test-mode/);
    expect(modeMismatch("live", true)).toBeNull();
    expect(modeMismatch("unknown", false)).toBeNull();
    expect(modeMismatch("test", null)).toBeNull();
  });
});
