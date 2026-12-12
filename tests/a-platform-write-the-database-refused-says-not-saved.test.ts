import { describe, expect, it, vi } from "vitest";

// A platform admin save that the database refused showed the database's own
// text in the toast ('new row violates row-level security policy for table
// "platform_coupons"', a constraint name, a bad uuid). The pages already pass
// the error through readableError with "That didn't save. Try again in a minute." as the
// fallback, but readableError shows any non-empty message as it is.
//
// Each platform write now throws WRITE_NOT_SAVED for a refused table read or
// write, logs only the code, and readableError turns that into the page's own
// sentence. This drives the real handlers against a service-role client whose
// every query is refused, and reads the toast the page would show.

let context: { supabase: unknown; userId: string };
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    type Handler = (a: { data: unknown; context: unknown }) => unknown;
    type Builder = {
      middleware: () => Builder;
      inputValidator: () => Builder;
      handler: (h: Handler) => (a: { data: unknown }) => Promise<unknown>;
    };
    const builder: Builder = {
      middleware: () => builder,
      inputValidator: () => builder,
      handler:
        (handler: Handler) =>
        async ({ data }: { data: unknown }) =>
          handler({ data, context }),
    };
    return builder;
  },
  createServerOnlyFn: (fn: unknown) => fn,
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));

const DB_TEXT = 'new row violates row-level security policy for table "platform_secret_table"';
const DB_CODE = "42501";

vi.mock("@/integrations/supabase/client.server", () => {
  const refused = { data: null, error: { message: DB_TEXT, code: DB_CODE } };
  const chain: object = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "then")
          return (resolve: (v: unknown) => unknown) => Promise.resolve(refused).then(resolve);
        return () => chain;
      },
    },
  );
  return { supabaseAdmin: { from: () => chain } };
});

const { readableError } = await import("@/lib/readable-error");
const { default: en } = await import("@/lib/i18n/locales/en");
const billing = await import("@/lib/platform-billing.functions");
const tenant = await import("@/lib/platform-tenant.functions");
const onboarding = await import("@/lib/platform-onboarding.functions");
const addons = await import("@/lib/platform-addons-admin.functions");
const directory = await import("@/lib/platform-directory.functions");
const referrals = await import("@/lib/platform-referrals.functions");
const plans = await import("@/lib/platform.functions");
const submissions = await import("@/lib/platform-website-submissions.functions");

const NOT_SAVED = en.common.notSaved;
const ORG = "22222222-2222-4222-8222-222222222222";
const ID = "33333333-3333-4333-8333-333333333333";
const USER = "44444444-4444-4444-8444-444444444444";

type Call = (a: { data: unknown }) => Promise<unknown>;
const writes: Array<[string, Call, unknown]> = [
  ["coupon Active switch", billing.setPlatformCouponActive as Call, { id: ID, is_active: false }],
  ["suspend a tenant", tenant.suspendTenant as Call, { organization_id: ORG, reason: "x" }],
  ["reactivate a tenant", tenant.reactivateTenant as Call, { organization_id: ORG }],
  ["add a support note", tenant.addTenantNote as Call, { organization_id: ORG, body: "note" }],
  ["delete a support note", tenant.deleteTenantNote as Call, { note_id: ID, organization_id: ORG }],
  [
    "turn a feature flag off",
    tenant.setTenantFeatureFlag as Call,
    { organization_id: ORG, flag_key: "k", enabled: null },
  ],
  ["revoke an invite", onboarding.revokePlatformInvite as Call, { id: ID }],
  ["resend an invite", onboarding.resendPlatformInvite as Call, { id: ID, extra_days: 7 }],
  [
    "set an add-on's status",
    addons.setPlatformAddonStatus as Call,
    { addonId: ID, status: "live" },
  ],
  [
    "post an announcement",
    directory.createAnnouncement as Call,
    { title: "t", body: "b", audience: "all", severity: "info" },
  ],
  ["delete an announcement", directory.deleteAnnouncement as Call, { id: ID }],
  [
    "save referral settings",
    referrals.updateReferralSettings as Call,
    { rewardPercent: 10, holdingDays: 30, volumeFlagThreshold: 5 },
  ],
  ["edit a plan", plans.updatePlatformPlan as Call, { planId: ID, name: "Plan" }],
  [
    "impersonate a user",
    plans.startImpersonation as Call,
    { organization_id: ORG, target_user_id: USER },
  ],
  [
    "mark a website form handled",
    submissions.markWebsiteSubmissionStatus as Call,
    { id: ID, status: "handled" },
  ],
  ["delete a website form", submissions.deleteWebsiteSubmission as Call, { id: ID }],
];

describe("a platform write the database refused", () => {
  for (const [what, call, data] of writes) {
    it(`${what}: the toast says it did not save, without the database's text`, async () => {
      context = {
        userId: "admin-user",
        supabase: { rpc: async () => ({ data: true, error: null }) },
      };
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      let thrown: unknown;
      try {
        await call({ data });
      } catch (e) {
        thrown = e;
      }
      expect(thrown, "the write must fail").toBeInstanceOf(Error);
      expect((thrown as Error).message).not.toContain("row-level security");
      expect(readableError(thrown, NOT_SAVED)).toBe(NOT_SAVED);
      // The log names the code, never the database's text.
      expect(JSON.stringify(logged.mock.calls)).not.toContain("platform_secret_table");
      logged.mockRestore();
    });
  }

  it("a sentence the product says still reaches the screen", () => {
    expect(
      readableError(new Error("That user is not a member of this organization."), NOT_SAVED),
    ).toBe("That user is not a member of this organization.");
  });
});
