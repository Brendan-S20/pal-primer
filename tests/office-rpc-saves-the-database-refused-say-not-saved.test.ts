import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

// The 90 office RPC calls the second sweep left (#1484 item 4(b)) rethrew the
// database's own text ('new row violates row-level security policy for table
// "…"') through throw new Error(error.message), and an office screen showed it.
// Every caller of the 70 below now shows the error through readableError, so
// each throws writeRefused: the database's text is logged by code and becomes
// WRITE_NOT_SAVED, the page says "That did not save. Try again.", and the
// function's own sentences ("forbidden", "staff not found", ...) are kept.
// This drives the real handlers against a client whose RPCs are refused.

let refusal = { message: "", code: "" };
const ID = "33333333-3333-4333-8333-333333333333";

const row: object = new Proxy(
  {},
  { get: (_t, p) => (p === "then" ? undefined : p === "length" ? 1 : ID) },
);
function query(): object {
  let single = false;
  const chain: object = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === "then") {
        const result = { data: single ? row : [row], error: null, count: 0 };
        return (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve);
      }
      return () => {
        if (prop === "single" || prop === "maybeSingle") single = true;
        return chain;
      };
    },
  });
  return chain;
}
const supabase: object = {
  from: () => query(),
  rpc: () => Promise.resolve({ data: null, error: refusal }),
  schema: () => supabase,
  storage: { from: () => query() },
  auth: { getUser: async () => ({ data: { user: { id: ID } }, error: null }) },
};

vi.mock("@tanstack/react-start", () => {
  type Handler = (a: { data: unknown; context: unknown }) => unknown;
  type Builder = {
    middleware: () => Builder;
    inputValidator: () => Builder;
    validator: () => Builder;
    handler: (h: Handler) => (a: { data: unknown }) => Promise<unknown>;
  };
  const builder: Builder = {
    middleware: () => builder,
    inputValidator: () => builder,
    validator: () => builder,
    handler:
      (handler: Handler) =>
      async ({ data }: { data: unknown }) =>
        handler({ data, context: { supabase, userId: ID, claims: { sub: ID } } }),
  };
  return { createServerFn: () => builder, createServerOnlyFn: (fn: unknown) => fn };
});
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: supabase }));
vi.mock("@/lib/authz.server", async (original) => ({
  ...(await original<object>()),
  resolveCaller: async () => ({ orgId: ID, role: "owner" }),
  requirePermission: async () => ({ orgId: ID, role: "owner" }),
  callerRoleOrNull: async () => "owner",
}));

const { readableError } = await import("@/lib/readable-error");
const { writeRefused } = await import("@/lib/error-tag");
const { default: en } = await import("@/lib/i18n/locales/en");
const NOT_SAVED = en.common.notSaved;

// Any field the handler reads is an id; that is enough to reach the RPC.
const data: object = new Proxy({}, { get: (_t, p) => (p === "then" ? undefined : ID) });
type Call = (a: { data: unknown }) => Promise<unknown>;

/** Office handlers whose RPC is the first thing the database refuses. */
const HANDLERS: Array<[string, string[]]> = [
  ["addons.functions", ["createAddonCharge", "voidAddonCharge", "setAddonSubscriptionStatus"]],
  ["auth-entry.functions", ["leaveBusinessIWasTurnedOffIn"]],
  ["calendar-feed.functions", ["revokeCalendarFeedLink"]],
  ["clients.functions", ["regeneratePortalLink", "recordClientSmsConsent"]],
  ["delete-account.functions", ["deleteMyAccount"]],
  ["dna.functions", ["logDnaSampleFromField"]],
  ["field-collections.functions", ["confirmFieldCollectionUnapplied", "rejectFieldCollection"]],
  ["franchise-membership.functions", ["joinFranchise", "removeFranchiseLocation"]],
  ["invoice-void.functions", ["voidRefundedInvoice"]],
  [
    "invoices.functions",
    [
      "generateInvoicesForOrg",
      "generateInvoiceForClient",
      "voidInvoice",

      "generatePrepaidInvoice",
      "addClientCredit",
    ],
  ],
  ["my-day.functions", ["confirmOpenVisit"]],
  ["org-features.functions", ["setCommercialAccounts"]],
  ["pet-safety.functions", ["setVaccineStartRule"]],
  ["plan-walker.functions", ["setPlanWalker"]],
  ["profile.functions", ["updateMyProfile"]],
  ["promotions.functions", ["redeemGiftCard"]],
  ["refunds.functions", ["recordManualRefund"]],
  ["reviews.functions", ["applyReferralCode"]],
  ["routing-runs.functions", ["markRoutingRunSeen"]],
  ["stations.functions", ["renumberStations"]],
  ["stay-booking.functions", ["confirmStay"]],
  ["stays.functions", ["cancelStay", "changeStay"]],
  ["subscriptions.functions", ["updateDeepCleanSettings"]],
  ["time-clock.functions", ["editTimeEntry", "addTimeEntry"]],
  ["users.functions", ["setStaffActive"]],
  ["visits.functions", ["generateVisits", "reorderRoute", "updateDispatchSettings"]],
  ["walk-groups.functions", ["assignWalkGroupsByCapacity"]],
];

async function thrownBy(module: string, name: string): Promise<unknown> {
  const mod = (await import(`@/lib/${module}.ts`)) as Record<string, Call>;
  try {
    await mod[name]({ data });
  } catch (e) {
    return e;
  }
  throw new Error(`${name} did not throw`);
}

describe("office RPC saves the database refused say they did not save", () => {
  for (const [module, names] of HANDLERS) {
    for (const name of names) {
      it(`${module} ${name}`, async () => {
        refusal = {
          message: 'new row violates row-level security policy for table "office_secret_table"',
          code: "42501",
        };
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
          const e = await thrownBy(module, name);
          expect((e as Error).message).not.toContain("row-level security");
          expect(readableError(e, NOT_SAVED)).toBe("That did not save. Try again.");
          expect(JSON.stringify(log.mock.calls)).not.toContain("office_secret_table");
        } finally {
          log.mockRestore();
        }
      });
    }
  }

  it("keeps the function's own sentences", async () => {
    for (const own of [
      "forbidden",
      "staff not found",
      "staff not in org",
      "visit not found",
      "amount must be positive",
      "a client is required to redeem a gift card",
      "not_signed_in",
    ]) {
      refusal = { message: own, code: "P0001" };
      const e = await thrownBy("users.functions", "setStaffActive");
      expect((e as Error).message).toBe(own);
      expect(readableError(e, NOT_SAVED)).toBe(own);
    }
  });

  it("writeRefused turns database text into the not-saved marker and keeps own text", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(
        readableError(writeRefused({ message: "permission denied for table x" }, "t"), NOT_SAVED),
      ).toBe(NOT_SAVED);
      expect(writeRefused({ message: "forbidden" }, "t").message).toBe("forbidden");
    } finally {
      log.mockRestore();
    }
  });
});

// The 70 calls, by function: the RPC's error is thrown through writeRefused.
// [file, rpc, function]
const SITES: Array<[string, string, string]> = [
  ["addons.functions.ts", "create_addon_charge", "createAddonCharge"],
  ["addons.functions.ts", "void_addon_charge", "voidAddonCharge"],
  ["addons.functions.ts", "set_addon_subscription_status", "setAddonSubscriptionStatus"],
  ["addons.functions.ts", "create_addon_charge", "approveAddonRequest"],
  ["auth-entry.functions.ts", "leave_business_i_was_turned_off_in", "leaveBusinessIWasTurnedOffIn"],
  ["calendar-feed.functions.ts", "calendar_feed_revoke", "revokeCalendarFeedLink"],
  ["clients.functions.ts", "regenerate_portal_token", "regeneratePortalLink"],
  ["clients.functions.ts", "record_client_sms_consent", "recordClientSmsConsent"],
  ["delete-account.functions.ts", "delete_my_account", "deleteMyAccount"],
  ["directory.functions.ts", "set_directory_booking", "saveDirectoryBooking"],
  ["directory.functions.ts", "set_directory_profile", "saveMyDirectoryProfile"],
  ["dna.functions.ts", "log_dna_sample_from_field", "logDnaSampleFromField"],
  ["field-collections.functions.ts", "confirm_field_collection", "confirmFieldCollectionUnapplied"],
  ["field-collections.functions.ts", "reject_field_collection", "rejectFieldCollection"],
  ["franchise-membership.functions.ts", "redeem_franchise_link_code", "joinFranchise"],
  ["franchise-membership.functions.ts", "unlink_franchise_child", "removeFranchiseLocation"],
  [
    "franchise-provision.functions.ts",
    "provision_franchise_location",
    "provisionFranchiseLocation",
  ],
  ["franchise-routing.functions.ts", "set_location_payment_routing", "setLocationCollection"],
  [
    "franchise-routing.functions.ts",
    "set_chargeback_responsibility",
    "setLocationChargebackPolicy",
  ],
  ["franchise.functions.ts", "mark_franchise_parent", "markSelfAsFranchiseParent"],
  ["franchise.functions.ts", "set_child_royalty_percent", "setChildRoyaltyRate"],
  ["franchise.functions.ts", "generate_franchise_settlements", "generateRoyaltyInvoices"],
  ["franchise.functions.ts", "create_franchise_link_code", "createFranchiseLinkCode"],
  ["invoice-void.functions.ts", "void_refunded_invoice", "voidRefundedInvoice"],
  ["invoices.functions.ts", "generate_invoices_for_org", "generateInvoicesForOrg"],
  ["invoices.functions.ts", "generate_invoice_for_client", "generateInvoiceForClient"],
  ["invoices.functions.ts", "void_invoice", "voidInvoice"],
  ["invoices.functions.ts", "confirm_field_collection", "bulkMarkInvoicesPaid"],
  ["invoices.functions.ts", "apply_credit_to_invoice", "applyCreditViaRpc"],
  ["invoices.functions.ts", "generate_prepaid_invoice", "generatePrepaidInvoice"],
  ["invoices.functions.ts", "post_credit_entry", "addClientCredit"],
  ["my-day.functions.ts", "confirm_open_visit", "confirmOpenVisit"],
  ["org-features.functions.ts", "set_org_commercial_accounts", "setCommercialAccounts"],
  ["pet-safety.functions.ts", "set_vaccine_start_rule", "setVaccineStartRule"],
  ["plan-walker.functions.ts", "set_plan_walker", "setPlanWalker"],
  ["profile.functions.ts", "update_my_staff_profile", "updateMyProfile"],
  ["promotions.functions.ts", "redeem_gift_card", "redeemGiftCard"],
  ["refunds.functions.ts", "refund_manual_payment", "recordManualRefund"],
  ["reviews.functions.ts", "apply_referral_code", "applyReferralCode"],
  ["routing-runs.functions.ts", "undo_routing_run", "undoRoutingRun"],
  ["routing-runs.functions.ts", "routing_run_seen", "markRoutingRunSeen"],
  ["setup-price.functions.ts", "update_org_standard_pricing", "adoptSetupAreaPrice"],
  ["stations.functions.ts", "renumber_property_stations", "renumberStations"],
  ["stay-booking.functions.ts", "confirm_stay", "confirmStay"],
  ["stays.functions.ts", "can_write_org", "requireOffice"],
  ["stays.functions.ts", "confirm_stay", "createStay"],
  ["stays.functions.ts", "cancel_stay", "cancelStay"],
  ["stays.functions.ts", "change_stay", "changeStay"],
  ["subscriptions.functions.ts", "update_org_deepclean_settings", "updateDeepCleanSettings"],
  ["time-clock.functions.ts", "office_edit_time_entry", "editTimeEntry"],
  ["time-clock.functions.ts", "office_add_time_entry", "addTimeEntry"],
  ["training-packages.server.ts", "book_training_package_plan", "bookTrainingSessions"],
  ["units.functions.ts", "create_addon_charge", "logUnitIncident"],
  ["users.functions.ts", "change_user_role", "changeUserRole"],
  ["users.functions.ts", "set_staff_active", "setStaffActive"],
  ["vaccines.functions.ts", "can_write_org", "officeDog"],
  ["visits.functions.ts", "generate_visits_through", "generateVisits"],
  ["visits.functions.ts", "reorder_route", "reorderRoute"],
  ["visits.functions.ts", "update_org_dispatch_settings", "updateDispatchSettings"],
  ["visits.functions.ts", "set_route_windows", "updateDispatchSettings"],
  ["visits.functions.ts", "office_complete_visit", "completeVisitFromOffice"],
  ["visits.functions.ts", "office_skip_visit", "cancelVisitFromOffice"],
  ["visits.functions.ts", "office_reopen_visit", "reopenVisitFromOffice"],
  ["visits.functions.ts", "office_mark_visit_missed", "markVisitMissedFromOffice"],
  ["visits.functions.ts", "bulk_reassign_visits", "redistributeStaffWork"],
  ["visits.functions.ts", "redistribute_staff_work", "redistributeStaffWork"],
  ["walk-groups.functions.ts", "can_write_org", "requireWalkGroupOffice"],
  ["walk-groups.functions.ts", "is_staff_off", "staffOffOn"],
  ["walk-groups.functions.ts", "assign_walk_group_if_open", "assignWalkGroupsByCapacity"],
  ["zones.functions.ts", "reorder_zones", "writeRanking"],
];

describe("each of the 70 RPC calls throws writeRefused", () => {
  it("lists 70 calls", () => expect(SITES.length).toBe(70));
  for (const [file, rpc, fn] of SITES) {
    it(`${file} ${rpc} (${fn})`, () => {
      const src = readFileSync(`src/lib/${file}`, "utf8");
      const guard = new RegExp(`throw writeRefused\\(\\w+, "${fn}"\\)`);
      let found = false;
      for (let at = src.indexOf(`"${rpc}"`); at > -1; at = src.indexOf(`"${rpc}"`, at + 1)) {
        const rest = src.slice(at, at + 4000);
        const hit = rest.search(guard);
        if (hit > -1 && !/throw new Error\(\w+\.message\)/.test(rest.slice(0, hit))) found = true;
      }
      expect(found).toBe(true);
    });
  }
});

// The callers that showed e.message as it was now go through readableError.
const CALLERS: Array<[string, RegExp]> = [
  ["src/components/DeleteAccountCard.tsx", /onError: \(e: Error\) => toast\.error\(e\.message\)/],
  [
    "src/routes/_authenticated/settings.franchise.tsx",
    /onError: \(e: Error\) => toast\.error\(e\.message\)/,
  ],
  ["src/components/ProvisionLocation.tsx", /onError: \(e: Error\) => toast\.error\(e\.message\)/],
  [
    "src/components/FranchiseLocationDrawer.tsx",
    /onError: \(e: Error\) => toast\.error\(e\.message\)/,
  ],
  ["src/components/ManualRefundAction.tsx", /setError\(e\.message\)/],
  ["src/components/CompletedVisitActions.tsx", /\(e as Error\)\.message/],
  ["src/components/clients/TrainingPackagesSection.tsx", /setError\(e\.message\)/],
];

describe("the callers no longer show the raw message", () => {
  for (const [file, raw] of CALLERS) {
    it(file, () => {
      const src = readFileSync(file, "utf8");
      expect(src).not.toMatch(raw);
      expect(src).toContain("readableError(");
    });
  }
});

// Left on purpose: the tech's offline queue reads the text to tell a timeout
// from a refusal, the sites are shared with portal/public/server paths, or the
// error is stored on a background run.
const LEFT: Array<[string, string]> = [
  ["time-clock.functions.ts", "clock_in"],
  ["time-clock.functions.ts", "clock_out"],
  ["my-day.functions.ts", "start_visit"],
  ["my-day.functions.ts", "complete_visit"],
  ["my-day.functions.ts", "skip_visit"],
  ["care-log.functions.ts", "record_care_entry"],
  ["care-log.functions.ts", "delete_care_entry"],
  ["walk-report.functions.ts", "record_walk_report"],
  ["groom-visit-extras.functions.ts", "set_groom_addon_done"],
  ["stations.functions.ts", "log_station_service"],
  ["field-collections.functions.ts", "record_field_collection"],
  ["groom-booking.server.ts", "generate_visits_core"],
  ["one-off-visit.server.ts", "generate_visits_for_subscription"],
  ["manual-invoice.server.ts", "create_manual_invoice"],
  ["auto-routing.server.ts", "capture_routing_run_undo"],
  ["auto-routing.server.ts", "seal_routing_run_undo"],
  ["route-plan.server.ts", "route_day_inputs"],
  ["route-plan.server.ts", "apply_route_plans"],
  ["org.functions.ts", "bootstrap_organization_and_finish"],
  ["org.functions.ts", "bootstrap_organization"],
];

describe("the 20 left alone still throw what they threw", () => {
  it("lists 20", () => expect(LEFT.length).toBe(20));
  for (const [file, rpc] of LEFT) {
    it(`${file} ${rpc}`, () => {
      const src = readFileSync(`src/lib/${file}`, "utf8");
      const at = src.indexOf(`"${rpc}"`);
      expect(at).toBeGreaterThan(-1);
      expect(src.slice(at, at + 3000)).toMatch(/throw new Error\(\w+\.message\)/);
    });
  }
});
