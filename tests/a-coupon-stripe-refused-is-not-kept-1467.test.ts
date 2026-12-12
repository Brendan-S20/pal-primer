// #1467: Stripe refusing coupons.create still saved the coupon and said
// "Stripe not configured".
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ insert: vi.fn(), create: vi.fn() }));
vi.mock("@tanstack/react-start", async () => ({
  createServerOnlyFn: (f: unknown) => f,
  createServerFn: (await import("./helpers/plain-server-fn")).plainServerFn,
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: () => ({ insert: h.insert }) },
}));
vi.mock("@/lib/stripe-client.server", () => ({
  makeStripe: async () => ({ coupons: { create: h.create, del: vi.fn() } }),
}));

import { createPlatformCoupon } from "@/lib/platform-billing.functions";
import { readableError } from "@/lib/readable-error";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("a coupon Stripe refused", () => {
  it("is not kept, and the screen says it did not save", async () => {
    vi.stubEnv("PLATFORM_STRIPE_SECRET_KEY", "sk_test_placeholder");
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.create.mockRejectedValue(new Error("Invalid API Key provided"));
    const call = createPlatformCoupon as unknown as (o: unknown) => Promise<unknown>;
    const thrown = await call({
      data: { code: "SPRING", percent_off: 20, duration: "once" },
      context: { supabase: { rpc: async () => ({ data: true, error: null }) }, userId: "u1" },
    }).catch((e: unknown) => e);
    const said = readableError(thrown, "That didn't save. Try again in a minute.");
    expect(said).toBe("That didn't save. Try again in a minute.");
    expect(h.insert).not.toHaveBeenCalled();
  });
});
