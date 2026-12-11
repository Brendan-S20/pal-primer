// #1306: the deferred texting-consent failure toast appended err.message
// ("Failed to fetch", a database message). The sentence stays; the tail goes.
// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const warning = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { warning, error: vi.fn(), success: vi.fn() } }));
vi.mock("@/lib/org.functions", () => ({
  bootstrapOrganization: async () => ({ ok: true, promoStored: null }),
  recordSmsConsent: async () => {
    throw new Error('duplicate key value violates "sms_consent_pkey" for +15550001111');
  },
}));
vi.mock("@/routes/get-started", () => ({ SMS_CONSENT_TEXT: "consent" }));
vi.mock("@/lib/mfa", () => ({ needsSecondStep: async () => false }));
vi.mock("@/lib/users.functions", () => ({ resyncMySeats: async () => ({ ok: true }) }));
vi.mock("@/lib/signup-attribution", () => ({
  readSignupAttribution: () => ({ ref: null, utm: null, promo: null }),
  clearSignupAttribution: () => {},
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }),
    }),
    rpc: async () => ({ data: null }),
    auth: { getUser: async () => ({ data: { user: null } }) },
  },
}));

const { ensureBootstrapped } = await import("@/lib/ensure-workspace");

describe("a texting consent that could not be recorded", () => {
  beforeEach(() => {
    warning.mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("warns with the existing sentence and none of the error text", async () => {
    const user = {
      id: "0d0d0d0d-0000-4000-8000-000000001306",
      email: "owner@example.com",
      app_metadata: { provider: "email", providers: ["email"] },
      user_metadata: {
        org_name: "Northside",
        display_name: "Owner",
        sms_consent: true,
        phone: "+15550001111",
      },
    };
    await ensureBootstrapped(user as any, { orgName: "Northside", displayName: "Owner" });
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning.mock.calls[0][0]).toBe(
      "Your texting consent from sign-up was not saved. Contact us so we can record it.",
    );
    expect(JSON.stringify((console.error as any).mock.calls)).not.toContain("+15550001111");
  });
});
