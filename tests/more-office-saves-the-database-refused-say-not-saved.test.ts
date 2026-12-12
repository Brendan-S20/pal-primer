import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

// The 80 office writes the first sweep left alone (#1484 item 2) rethrew the
// database's own text ('new row violates row-level security policy for table
// "…"') because a caller showed e.message as it is, or the function is also
// called from somewhere else. Every caller of the writes below now shows the
// error through readableError (or readableSaveError) and no other code path
// calls them, so each now throws writeRefused: the database's text is logged by
// code and becomes WRITE_NOT_SAVED, which the page turns into its own "not
// saved" sentence. This drives the real handlers against a client whose reads
// succeed and whose writes are refused, then reads the callers' toasts.

let refusal = { message: "", code: "" };
const ID = "33333333-3333-4333-8333-333333333333";

const row: object = new Proxy(
  {},
  {
    get: (_t, p) => (p === "then" ? undefined : p === "length" ? 1 : p === "timezone" ? "UTC" : ID),
  },
);
function query(): object {
  let wrote = false;
  let single = false;
  const chain: object = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === "then") {
        const result = wrote
          ? { data: null, error: refusal }
          : { data: single ? row : [row], error: null, count: 0 };
        return (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve);
      }
      return () => {
        if (["insert", "update", "upsert", "delete"].includes(String(prop))) wrote = true;
        if (prop === "single" || prop === "maybeSingle") single = true;
        return chain;
      };
    },
  });
  return chain;
}
const supabase: object = {
  from: () => query(),
  rpc: () => Promise.resolve({ data: null, error: null }),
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
const { default: en } = await import("@/lib/i18n/locales/en");
const NOT_SAVED = en.common.notSaved;

// Any field the handler reads is an id; that is enough to reach the write.
const data: object = new Proxy({}, { get: (_t, p) => (p === "then" ? undefined : ID) });
type Call = (a: { data: unknown }) => Promise<unknown>;

/** Office handlers whose write is the first thing the database refuses. */
const HANDLERS: Array<[string, string[]]> = [
  ["accounting.functions", ["saveQuickBooksMapping"]],
  ["automation.functions", ["updateAutomationSettings"]],
  ["blackouts.functions", ["addBlackout"]],
  ["campaigns.functions", ["deleteCampaignDraft"]],
  ["digest.functions", ["updateDigestSettings"]],
  ["directory-photos.functions", ["updateMyDirectoryPhoto", "removeMyDirectoryPhoto"]],
  ["expenses.functions", ["deleteExpense", "setMileageRate"]],
  ["invoices.functions", ["resumeAutopay"]],
  ["processing-fee.functions", ["setProcessingFeePassThrough", "attestCardSurcharge"]],
  ["properties.functions", ["setPropertyZoneOverride", "setPropertyEstimateOverride"]],
  ["push.functions", ["unsubscribeStaffNativePush"]],
  ["quotes.functions", ["markQuoteConverted"]],
  ["reviews.functions", ["updateReviewSettings"]],
  ["subscriptions.functions", ["deleteDraftSubscription"]],
  ["tips.functions", ["setTipsEnabled"]],
  ["units.functions", ["createUnit", "logUnitIncident"]],
  ["users.functions", ["createOrgInvite", "setStaffRouting"]],
  ["webhooks.functions", ["updateWebhookEndpoint", "deleteWebhookEndpoint", "sendWebhookTest"]],
  ["zones.functions", ["deleteZone"]],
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

describe("a second batch of office saves the database refused says it did not save", () => {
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
          expect(readableError(e, NOT_SAVED)).toBe("That didn't save. Try again in a minute.");
          expect(JSON.stringify(log.mock.calls)).not.toContain("office_secret_table");
        } finally {
          log.mockRestore();
        }
      });
    }
  }
});

// The office writes, and the reads inside them, by function: each throws writeRefused, so the database's text
// never reaches a toast. Read straight from the source because many of these
// stop at a precondition before the write and cannot be reached by a stub.
const SITES: Array<[string, string, number]> = [
  ["accounting-oauth", "startAccountingOAuth", 1],
  ["accounting", "saveQuickBooksMapping", 1],
  ["addons", "approveAddonRequest", 3],
  ["addons", "declineAddonRequest", 1],
  ["automation", "updateAutomationSettings", 1],
  ["blackouts", "addBlackout", 1],
  ["campaigns", "saveCampaignDraft", 2],
  ["campaigns", "deleteCampaignDraft", 1],
  ["clients", "onboardClient", 5],
  ["clients", "deleteClientIfNoHistory", 4],
  ["concerns", "linkRecleanVisit", 3],
  ["concerns", "linkOneOffBooking", 3],
  ["digest", "updateDigestSettings", 1],
  ["directory-photos", "addMyDirectoryPhoto", 1],
  ["directory-photos", "updateMyDirectoryPhoto", 1],
  ["directory-photos", "removeMyDirectoryPhoto", 1],
  ["expenses", "createExpense", 1],
  ["expenses", "updateExpense", 2],
  ["expenses", "deleteExpense", 1],
  ["expenses", "setMileageRate", 1],
  ["groom", "deleteServiceSizeRule", 1],
  ["imports", "markSuperseded", 1],
  ["imports", "previewImport", 2],
  ["invoices", "createInvoicePaymentIntent", 3],
  ["invoices", "resumeAutopay", 1],
  ["messages", "sendSmsToClient", 3],
  ["org", "setPortalSlug", 1],
  ["payment-methods", "setDefaultPaymentMethod", 1],
  ["payment-methods", "createSetupIntentForClient", 1],
  ["payment-methods", "finalizeCardSetupForClient", 1],
  ["processing-fee", "setProcessingFeePassThrough", 1],
  ["processing-fee", "attestCardSurcharge", 1],
  ["profile", "setMyAvatar", 1],
  ["properties", "createProperty", 2],
  ["properties", "updateProperty", 2],
  ["properties", "updatePropertyBoundary", 1],
  ["properties", "setPropertyZoneOverride", 2],
  ["properties", "setPropertyEstimateOverride", 1],
  ["push", "unsubscribeStaffNativePush", 1],
  ["quotes", "markQuoteConverted", 1],
  ["quotes", "invoiceQuoteOneTimeCharges", 3],
  ["reviews", "updateReviewSettings", 1],
  ["subscriptions", "createSubscriptionPlans", 1],
  ["subscriptions", "trimSeriesVisits", 1],
  ["subscriptions", "updateSubscription", 1],
  ["subscriptions", "pauseSubscription", 1],
  ["subscriptions", "deleteDraftSubscription", 4],
  ["texting-registration", "saveTextingDraft", 2],
  ["tips", "setTipsEnabled", 1],
  ["units", "createUnit", 2],
  ["units", "unitIncidentAddonServiceId", 2],
  ["units", "logUnitIncident", 4],
  ["users", "createOrgInvite", 5],
  ["users", "setStaffRouting", 1],
  ["webhooks", "createWebhookEndpoint", 3],
  ["webhooks", "updateWebhookEndpoint", 1],
  ["webhooks", "rotateWebhookSecret", 2],
  ["webhooks", "deleteWebhookEndpoint", 1],
  ["webhooks", "sendWebhookTest", 1],
  ["zones", "createZone", 1],
  ["zones", "updateZone", 2],
  ["zones", "deleteZone", 1],
];

describe("every office write whose callers now show readableError throws writeRefused", () => {
  it("covers 104 writes and the reads inside them", () => {
    expect(SITES.reduce((n, [, , c]) => n + c, 0)).toBe(104);
  });

  it.each(SITES)("%s %s throws writeRefused at %i write(s)", (file, name, count) => {
    const source = readFileSync(`src/lib/${file}.functions.ts`, "utf8");
    const found = source.match(new RegExp(`writeRefused\\(\\w+, "${name}"\\)`, "g")) ?? [];
    expect(found).toHaveLength(count);
  });
});

describe("the screens that showed e.message show the page's own sentence instead", () => {
  const SHOWS_RAW: Array<[string, RegExp]> = [
    [
      "src/components/ScheduleRecleanDialog.tsx",
      /onError: \(e: Error\) => toast\.error\(e\.message\)/,
    ],
    [
      "src/components/BookOneOffRequestDialog.tsx",
      /onError: \(e: Error\) => toast\.error\(e\.message\)/,
    ],
    ["src/components/settings/ServiceSizeRulesEditor.tsx", /setError\(e\.message\)/],
    [
      "src/routes/_authenticated/imports.index.tsx",
      /toast\.error\(e\?\.message \?\? "Preview failed"\)/,
    ],
    [
      "src/routes/_authenticated/messages.$clientId.tsx",
      /onError: \(e: Error\) => toast\.error\(e\.message\)/,
    ],
    [
      "src/routes/_authenticated/settings.webhooks.tsx",
      /return \(e as Error\)\?\.message \|\| fallback/,
    ],
    [
      "src/routes/_authenticated/settings.accounting.tsx",
      /setMsg\(err\?\.message \?\? "Couldn't (?:save|start)/,
    ],
    ["src/components/client-detail/PropertyDrawer.tsx", /boundaryError: \(e as Error\)\.message/],
    ["src/components/client-detail/BillingTab.tsx", /\{\(q\.error as Error\)\.message\}<\/p>/],
    ["src/components/StaffInvoicePayForm.tsx", /\? intentM\.error\.message/],
    ["src/routes/_authenticated/settings.reviews.tsx", /: e\.message,/],
  ];
  it.each(SHOWS_RAW)("%s", (file, raw) => {
    expect(readFileSync(file, "utf8")).not.toMatch(raw);
  });

  it("the setup steps show their own line for a refused write", async () => {
    const { readableSaveError, SAVE_FAILED_FALLBACK } = await import("@/lib/setup-step-save");
    const { WRITE_NOT_SAVED } = await import("@/lib/error-tag");
    expect(readableSaveError(new Error(WRITE_NOT_SAVED))).toBe(SAVE_FAILED_FALLBACK);
    expect(readableSaveError(new Error("That address is taken."))).toBe("That address is taken.");
  });

  it("the webhooks page shows its own sentence for a refused write", async () => {
    const { readableError } = await import("@/lib/readable-error");
    const { WRITE_NOT_SAVED } = await import("@/lib/error-tag");
    expect(readableError(new Error(WRITE_NOT_SAVED), "Couldn't save the endpoint.")).toBe(
      "Couldn't save the endpoint.",
    );
  });
});

describe("a database timeout in a queued tech write stays a transport failure", () => {
  it("createExpense with a statement timeout throws an error the offline queue retries", async () => {
    const { isTransportFailure } = await import("@/lib/offline/run-or-queue");
    refusal = { message: "canceling statement due to statement timeout", code: "57014" };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const e = await thrownBy("expenses.functions", "createExpense");
      expect(isTransportFailure(e)).toBe(true);
      expect(readableError(e, NOT_SAVED)).toBe("That didn't save. Try again in a minute.");
    } finally {
      log.mockRestore();
    }
  });
});

describe("a role the database refuses at clients.new still gets the role sentence", () => {
  const SUBSCRIPTION_REFUSED =
    'Your role is not allowed to set up this subscription. Tick "Skip subscription for now" to save the client without one, and ask the owner to add it.';

  // onboardClient stops at a precondition a stub cannot get past, so this
  // feeds the helper it throws through the policy's own text (#662) and reads
  // the result the way clients.new does.
  it("onboardClient's refused write reads as the screen's refused sentence", async () => {
    const { writeRefused } = await import("@/lib/error-tag");
    const { serverErrorMessage } = await import("@/lib/server-outcome");
    const { readFileSync } = await import("node:fs");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const e = writeRefused(
        {
          message: 'new row violates row-level security policy for table "subscriptions"',
          code: "42501",
        },
        "onboardClient",
      );
      const opts = {
        fallback: "The client could not be saved. Try again.",
        refused: SUBSCRIPTION_REFUSED,
      };
      expect(serverErrorMessage(e, opts)).toBe(SUBSCRIPTION_REFUSED);
      expect(serverErrorMessage(e, { fallback: opts.fallback })).not.toBe(opts.fallback);
      expect(readableError(e, NOT_SAVED)).toBe("That didn't save. Try again in a minute.");
      expect(JSON.stringify(log.mock.calls)).not.toContain("subscriptions");
      // and onboardClient's writes do go through that helper
      const src = readFileSync("src/lib/clients.functions.ts", "utf8");
      const body = src.slice(src.indexOf("export const onboardClient"));
      expect(body.slice(0, body.indexOf("\nexport ")).match(/writeRefused\(/g)?.length).toBe(5);
    } finally {
      log.mockRestore();
    }
  });
});
