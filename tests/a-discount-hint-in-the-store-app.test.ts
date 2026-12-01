import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// #1119. Two things the iOS and Android apps got wrong about a promo code:
//  1. the line under the code box read the server's coupon description,
//     "20% off for as long as you subscribe, applied at checkout", a purchase
//     the store apps never offer (app-store-billing);
//  2. a code that could not be kept on the new business was dropped without a
//     word at first sign-in, where most signups build their workspace.

// Same rule as tests/the-store-app-copy-names-no-purchase.test.ts.
const PURCHASE =
  /\b(choose a plan|pick a plan|upgrade|subscribe|subscribed|checkout|buy|purchase|reactivate)\b/i;
const DESTINATION = /houndstack\.com|https?:|on the web/i;

const mocks = vi.hoisted(() => ({
  platform: vi.fn(() => "web"),
  toastWarning: vi.fn(),
  bootstrap: vi.fn(),
  attribution: { promo: "LAUNCH20" as string | undefined },
}));

vi.mock("@/lib/native", () => ({ platform: mocks.platform }));
vi.mock("sonner", () => ({ toast: { warning: mocks.toastWarning } }));
vi.mock("@/lib/mfa", () => ({ needsSecondStep: async () => false }));
vi.mock("@/lib/signup-marker", () => ({ isUnfinishedSignup: () => true }));
vi.mock("@/lib/signup-attribution", () => ({
  readSignupAttribution: () => ({ promo: mocks.attribution.promo }),
  clearSignupAttribution: () => {},
}));
vi.mock("@/lib/org.functions", () => ({ bootstrapOrganization: mocks.bootstrap }));
vi.mock("@/integrations/supabase/client", () => {
  const roles = {
    select: () => roles,
    eq: () => roles,
    maybeSingle: async () => ({ data: null }),
  };
  return {
    supabase: {
      from: () => roles,
      // is_platform_admin false; no pending invite to accept.
      rpc: async () => ({ data: null, error: null }),
    },
  };
});

import { couponDiscountLabel } from "@/lib/signup-codes.server";
import { promoAcceptedMessage, promoLostMessage } from "@/lib/finish-signup";
import { ensureBootstrapped } from "@/lib/ensure-workspace";

const user = {
  id: "00000000-0000-0000-0000-000000000001",
  email: "owner@example.test",
  user_metadata: { org_name: "Test Scoopers", display_name: "Test Owner" },
};

describe("the line under the promo box (#1119)", () => {
  const webCoupon = `${couponDiscountLabel({
    percent_off: 20,
    amount_off_cents: null,
    duration: "forever",
    duration_in_months: null,
  })}, applied at checkout`;

  it("the rule catches what the server says about a coupon", () => {
    // Without "checkout" and "subscribed" in the rule, the founding line and
    // the coupon line both slipped past #1113's check.
    expect(webCoupon).toMatch(PURCHASE);
    expect("15% off your plan price for as long as you stay subscribed").toMatch(PURCHASE);
  });

  it("a store build says only that the code is good", () => {
    const line = promoAcceptedMessage("coupon", webCoupon, false);
    expect(line).toBe("Code accepted. It will be kept on your new account.");
    expect(line).not.toMatch(PURCHASE);
    expect(line).not.toMatch(DESTINATION);
  });

  it("the web keeps the server's own words", () => {
    expect(promoAcceptedMessage("coupon", webCoupon, true)).toBe(webCoupon);
  });

  it("a referral line names no purchase and is shown as it comes", () => {
    expect(promoAcceptedMessage("referral", "Referred by Acme", false)).toBe("Referred by Acme");
  });

  it("Get started draws the line through it, with the store gate", () => {
    const src = readFileSync(join(process.cwd(), "src/routes/get-started.tsx"), "utf8").replace(
      /^[ \t]*\/\/.*$/gm,
      "",
    );
    expect(src).not.toMatch(/✓ \{promoStatus\.message\}/);
    expect(src).toMatch(
      /promoAcceptedMessage\(\s*promoStatus\.kind,\s*promoStatus\.message,\s*saasPurchaseAllowed\(platform\(\)\),?\s*\)/,
    );
  });
});

describe("a code lost at first sign-in is said (#1119)", () => {
  beforeEach(() => {
    mocks.toastWarning.mockReset();
    mocks.bootstrap.mockReset();
    mocks.platform.mockReturnValue("web");
    mocks.attribution.promo = "LAUNCH20";
  });

  it("warns with the web wording on the web", async () => {
    mocks.bootstrap.mockResolvedValue({ organizationId: "o", promoStored: false });
    expect(await ensureBootstrapped(user)).toBe(true);
    expect(mocks.toastWarning).toHaveBeenCalledTimes(1);
    expect(mocks.toastWarning.mock.calls[0][0]).toBe(promoLostMessage("LAUNCH20", true));
  });

  for (const os of ["ios", "android"]) {
    it(`warns with no purchase named in the ${os} app`, async () => {
      mocks.platform.mockReturnValue(os);
      mocks.bootstrap.mockResolvedValue({ organizationId: "o", promoStored: false });
      await ensureBootstrapped(user);
      const line = mocks.toastWarning.mock.calls[0][0] as string;
      expect(line).toBe(promoLostMessage("LAUNCH20", false));
      expect(line).not.toMatch(PURCHASE);
      expect(line).not.toMatch(DESTINATION);
    });
  }

  it("says nothing when the code was kept, or there was none to keep", async () => {
    mocks.bootstrap.mockResolvedValue({ organizationId: "o", promoStored: true });
    await ensureBootstrapped(user);
    mocks.bootstrap.mockResolvedValue({ organizationId: "o", promoStored: null });
    await ensureBootstrapped(user);
    mocks.attribution.promo = undefined;
    mocks.bootstrap.mockResolvedValue({ organizationId: "o", promoStored: false });
    await ensureBootstrapped(user);
    expect(mocks.toastWarning).not.toHaveBeenCalled();
  });
});
