import { describe, expect, it, vi } from "vitest";

// An office save the database refused showed the database's own text in the
// toast ('new row violates row-level security policy for table "…"', a
// constraint name, a bad uuid). The pages pass the error through readableError
// with their own "not saved" line as the fallback, but readableError shows any
// non-empty message as it is.
//
// Each office write now throws writeRefused: the database's own text is logged
// by code and becomes WRITE_NOT_SAVED, which readableError turns into the
// page's sentence; a refusal the product raises in its own words (a plan gate,
// a missing completion photo) keeps them. This drives the real handlers
// against a client whose reads succeed and whose writes are refused.

let refusal = { message: "", code: "" };
const ID = "33333333-3333-4333-8333-333333333333";

const row: object = new Proxy(
  {},
  { get: (_t, p) => (p === "then" ? undefined : p === "length" ? 1 : ID) },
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
  ["addons.functions", ["upsertAddonService", "createAddonSubscription"]],
  ["announcements-viewer.functions", ["dismissAnnouncement"]],
  ["blackouts.functions", ["deleteBlackout"]],
  ["client-notes.functions", ["createClientNote", "updateClientNote", "deleteClientNote"]],
  ["clients.functions", ["createClientHold", "endClientHold"]],
  ["concerns.functions", ["updateConcernStatus"]],
  ["dna.functions", ["updateDnaMatch", "deleteDnaMatch"]],
  ["dogs.functions", ["updateDog", "removeDog", "setDogDna"]],
  ["email-settings.functions", ["updateEmailSettings"]],
  ["holidays.functions", ["addHoliday", "deleteHoliday"]],
  ["imports.functions", ["cancelImport"]],
  ["inventory.functions", ["recordMovement"]],
  ["leads.functions", ["setLeadFormConfig", "updateLeadStatus"]],
  ["live-activity.functions", ["saveLiveActivityToken", "endLiveActivityToken"]],
  ["live-tracking.functions", ["stopLiveLocation"]],
  ["neighbors.functions", ["addNeighborLead", "updateNeighborLead", "deleteNeighborLead"]],
  [
    "notifications-center.functions",
    [
      "markNotificationRead",
      "deleteNotification",
      "markAllNotificationsRead",
      "setMyNotificationLanguage",
    ],
  ],
  ["onboarding.functions", ["dismissOnboarding"]],
  ["pet-groom-notes.functions", ["savePetGroomNote"]],
  ["promotions.functions", ["deletePromoCode", "voidGiftCard"]],
  ["properties.functions", ["setPropertyArchived", "deletePropertyIfNoHistory"]],
  ["push.functions", ["unsubscribeStaffPush"]],
  ["quotes.functions", ["deleteQuoteDraft", "withdrawQuote"]],
  ["review-queue.functions", ["resolveReviewItem"]],
  ["role-permissions.functions", ["resetRolePermissions"]],
  ["sales-tax.functions", ["updateSalesTaxSettings"]],
  ["setup-price.functions", ["adoptSetupAreaPrice"]],
  ["setup-walk-prices.functions", ["setSetupWalkPrices"]],
  ["skip-rules.functions", ["upsertSkipRule"]],
  ["staff-services.functions", ["setStaffServices"]],
  [
    "stations.functions",
    ["upsertStation", "deleteStation", "upsertFacility", "createManifest", "deleteManifest"],
  ],
  ["stay-deposit.functions", ["setStayDepositRule"]],
  ["subscriptions.functions", ["applyFrequencyChangeRequest"]],
  ["units.functions", ["updateUnit"]],
  ["users.functions", ["revokeOrgInvite", "setStaffAddresses", "addTimeOff", "removeTimeOff"]],
  ["visits.functions", ["setVisitRoutePinned", "deleteVisitPhotoFromOffice"]],
  ["walk-groups.functions", ["setWalkerDogCap"]],
  ["zones.functions", ["setZoneEnabled"]],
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

describe("an office save the database refused says it did not save", () => {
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

  it("a refusal in the product's own words still shows as it is", async () => {
    refusal = {
      message: "A completion photo is required before completing this visit",
      code: "P0001",
    };
    const e = await thrownBy("dogs.functions", "updateDog");
    expect(readableError(e, NOT_SAVED)).toBe(
      "A completion photo is required before completing this visit",
    );
  });
});

describe("writeRefused tells the database's text from the product's", () => {
  const DATABASE = [
    'duplicate key value violates unique constraint "zones_org_name_key"',
    'insert or update on table "dogs" violates foreign key constraint "dogs_property_id_fkey"',
    'null value in column "name" of relation "stations" violates not-null constraint',
    'new row for relation "visits" violates check constraint "visits_status_check"',
    'invalid input syntax for type uuid: "abc"',
    "value too long for type character varying(80)",
    "Could not find the 'colour' column of 'dogs' in the schema cache",
    "Cannot coerce the result to a single JSON object",
  ];
  const PRODUCT = [
    "PLAN_UPGRADE_REQUIRED: Franchise management is included on Enterprise and above.",
    "A completion photo is required before completing this visit",
    "These account fields can only be changed by the platform.",
    "Not authorized",
  ];

  it.each(DATABASE)("hides %s", async (message) => {
    const { writeRefused, WRITE_NOT_SAVED } = await import("@/lib/error-tag");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(writeRefused({ message, code: "23505" }, "test").message).toBe(WRITE_NOT_SAVED);
      expect(JSON.stringify(log.mock.calls)).not.toContain(message);
    } finally {
      log.mockRestore();
    }
  });

  it.each(PRODUCT)("keeps %s", async (message) => {
    const { writeRefused } = await import("@/lib/error-tag");
    expect(writeRefused({ message, code: "P0001" }, "test").message).toBe(message);
  });
});

describe("a database timeout is not a refusal (the offline queue retries it)", () => {
  const TIMEOUTS = [
    "canceling statement due to statement timeout",
    "canceling statement due to lock timeout",
  ];

  it.each(TIMEOUTS)(
    "%s stays a transport failure and still reads as not saved",
    async (message) => {
      const { writeRefused, WRITE_NOT_SAVED } = await import("@/lib/error-tag");
      const { isTransportFailure } = await import("@/lib/offline/run-or-queue");
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const e = writeRefused({ message, code: "57014" }, "test");
        expect(e.message).toBe(`${WRITE_NOT_SAVED}: timeout`);
        expect(isTransportFailure(e)).toBe(true);
        expect(readableError(e, NOT_SAVED)).toBe("That didn't save. Try again in a minute.");
        expect(JSON.stringify(log.mock.calls)).not.toContain(message);
      } finally {
        log.mockRestore();
      }
    },
  );

  it("other database text stays plain write_not_saved and is not a transport failure", async () => {
    const { writeRefused, WRITE_NOT_SAVED } = await import("@/lib/error-tag");
    const { isTransportFailure } = await import("@/lib/offline/run-or-queue");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const message of [
        "deadlock detected",
        "canceling statement due to user request",
        'duplicate key value violates unique constraint "x"',
      ]) {
        const e = writeRefused({ message, code: "23505" }, "test");
        expect(e.message).toBe(WRITE_NOT_SAVED);
        expect(isTransportFailure(e)).toBe(false);
      }
    } finally {
      log.mockRestore();
    }
  });

  it("savePetGroomNote with a statement timeout throws a transport-classed error", async () => {
    const { isTransportFailure } = await import("@/lib/offline/run-or-queue");
    refusal = { message: "canceling statement due to statement timeout", code: "57014" };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const e = await thrownBy("pet-groom-notes.functions", "savePetGroomNote");
      expect(isTransportFailure(e)).toBe(true);
      expect(readableError(e, NOT_SAVED)).toBe("That didn't save. Try again in a minute.");
    } finally {
      log.mockRestore();
    }
  });
});

describe("a role the database refuses still gets the role sentence, not the generic fallback", () => {
  const REFUSALS: Array<[string, { message: string; code: string }]> = [
    [
      "a row-level security policy",
      {
        message: 'new row violates row-level security policy for table "role_permissions"',
        code: "42501",
      },
    ],
    [
      "a missing table grant",
      { message: "permission denied for table role_permissions", code: "42501" },
    ],
    ["the code alone", { message: "", code: "42501" }],
  ];

  it.each(REFUSALS)("%s: settings.roles shows the owner-only sentence", async (_n, refused) => {
    const { serverErrorMessage, NOT_ALLOWED_MESSAGE } = await import("@/lib/server-outcome");
    const { ONLY_THE_OWNER_SETS_ROLE_PERMISSIONS } =
      await import("@/lib/role-permissions.functions");
    refusal = refused;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const e = await thrownBy("role-permissions.functions", "resetRolePermissions");
      const opts = {
        fallback: "That role could not be reset.",
        refused: ONLY_THE_OWNER_SETS_ROLE_PERMISSIONS,
      };
      expect(serverErrorMessage(e, opts)).toBe(ONLY_THE_OWNER_SETS_ROLE_PERMISSIONS);
      expect(serverErrorMessage(e, { fallback: opts.fallback })).toBe(NOT_ALLOWED_MESSAGE);
      expect(JSON.stringify(log.mock.calls)).not.toContain("role_permissions");
    } finally {
      log.mockRestore();
    }
  });

  it("the marker still reads as not saved, and is not a transport failure", async () => {
    const { writeRefused, WRITE_NOT_SAVED } = await import("@/lib/error-tag");
    const { isTransportFailure } = await import("@/lib/offline/run-or-queue");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const e = writeRefused({ message: "permission denied for table x", code: "42501" }, "test");
      expect(e.message).toBe(`${WRITE_NOT_SAVED}: not_allowed`);
      expect(readableError(e, NOT_SAVED)).toBe("That didn't save. Try again in a minute.");
      expect(isTransportFailure(e)).toBe(false);
    } finally {
      log.mockRestore();
    }
  });

  it("other database text still gets the generic fallback", async () => {
    const { serverErrorMessage } = await import("@/lib/server-outcome");
    refusal = { message: 'duplicate key value violates unique constraint "x"', code: "23505" };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const e = await thrownBy("role-permissions.functions", "resetRolePermissions");
      expect(serverErrorMessage(e, { fallback: "That role could not be reset." })).toBe(
        "That role could not be reset.",
      );
    } finally {
      log.mockRestore();
    }
  });
});
