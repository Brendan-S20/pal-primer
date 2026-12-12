// Items 5 and 6 of #1484: office saves that rethrew the database's own text.
// Each now throws writeRefused (database text -> logged by tag, WRITE_NOT_SAVED),
// so the page says "That didn't save. Try again in a minute.". Push and stations use
// their existing sentences.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { inspect } from "node:util";
import { describe, expect, it, vi } from "vitest";

let refusal = { message: "", code: "" };
let failing = false;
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
        const result = failing
          ? { data: null, error: refusal, count: null }
          : { data: single ? row : [row], error: null, count: 0 };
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
type Call = (a: { data: unknown }) => Promise<unknown>;

const { STATIONS_COULD_NOT_LOAD, listStations } = await import("@/lib/stations.functions");
const { updateOwnOrg } = await import("@/lib/org-write.server");
const { updateWithCountryFallback } = await import("@/lib/org-country-column");
const SECRET = 'new row violates row-level security policy for table "office_secret_table"';

describe("office saves (#1484 items 5 and 6) say they did not save", () => {
  it("updateOwnOrg: a refused organizations write is the not-saved marker, logged by tag only", async () => {
    refusal = { message: SECRET, code: "42501" };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const db = {
        from: () => ({
          update: () => ({
            eq: () => ({ select: async () => ({ data: null, error: refusal }) }),
          }),
        }),
      };
      const e = await updateOwnOrg(db, ID, { name: "x" }).catch((x: unknown) => x);
      expect((e as Error).message).not.toContain("row-level security");
      expect(readableError(e, NOT_SAVED)).toBe("That didn't save. Try again in a minute.");
      expect(inspect(log.mock.calls)).not.toContain("office_secret_table");
    } finally {
      log.mockRestore();
    }
  });

  it("updateOwnOrg keeps its own no-write-access sentence", async () => {
    const db = {
      from: () => ({
        update: () => ({ eq: () => ({ select: async () => ({ data: [], error: null }) }) }),
      }),
    };
    const e = await updateOwnOrg(db, ID, {}).catch((x: unknown) => x);
    expect((e as Error).message).toContain("doesn't have write access");
  });

  it("a stations load the database refused uses the existing stations.couldNotLoad sentence", async () => {
    expect(STATIONS_COULD_NOT_LOAD).toBe(en.stations.couldNotLoad);
    refusal = { message: SECRET, code: "42501" };
    failing = true;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const e = await (listStations as unknown as Call)({ data: { propertyId: ID } }).catch(
        (x: unknown) => x,
      );
      expect((e as Error).message).toBe(en.stations.couldNotLoad);
      expect(inspect(log.mock.calls)).not.toContain("office_secret_table");
    } finally {
      failing = false;
      log.mockRestore();
    }
  });

  it("the push-notification text is the existing one the toggle falls back to", () => {
    expect(en.push.enableFailed).toBe("Could not enable notifications");
  });
});

// Function bodies: the database's error is thrown through writeRefused.
// [file, function, writeRefused throws expected in it]
const SITES: Array<[string, string, number]> = [
  ["account-texts.server.ts", "withdrawAccountTextConsent", 3],
  ["invite-resend.server.ts", "renewAndResend", 1],
  ["org-write.server.ts", "updateOwnOrg", 1],
  ["qbo-connection.server.ts", "disconnectQbo", 1],
  ["zone-zip-backfill.server.ts", "applyZoneZipBackfill", 1],
  ["zones-redetect.server.ts", "redetectZonesForOrg", 1],
  ["agreements.functions.ts", "saveAgreement", 1],
  ["auto-routing.server.ts", "startAndRunAutoRouting", 1],
  ["clients.functions.ts", "updateClient", 2],
  ["demo.functions.ts", "reseedDemoData", 1],
  ["imports.functions.ts", "selectAll", 1],
  ["imports.functions.ts", "countWhereIn", 1],
  ["imports.functions.ts", "undoImport", 2],
  ["imports.functions.ts", "retryImport", 4],
  ["pet-safety.functions.ts", "addPetSafetyEntry", 1],
  ["stay-deposit.functions.ts", "setStaySummaryCatchUp", 1],
  ["subscriptions.functions.ts", "writePlanLifecycle", 2],
  ["users.functions.ts", "createOrgInvite", 5],
  ["vaccines.functions.ts", "addVaccination", 2],
  ["vaccines.functions.ts", "deleteVaccination", 2],
  ["visits.functions.ts", "correctVisitTimestamps", 2],
  ["visits.functions.ts", "deleteVisitPhotoFromOffice", 3],
  ["push.server.ts", "savePushSubscription", 2],
];

function body(file: string, fn: string): string {
  const src = readFileSync(`src/lib/${file}`, "utf8");
  const start = src.search(new RegExp(`(?:const|function) ${fn}\\b`));
  expect(start, `${fn} in ${file}`).toBeGreaterThan(-1);
  const rest = src.slice(start + 1);
  const next = rest.search(/\n(?:export )?(?:async )?(?:const|function) \w+/);
  return next < 0 ? rest : rest.slice(0, next);
}

describe("each office save in items 5 and 6 throws through writeRefused", () => {
  for (const [file, fn, n] of SITES) {
    it(`${file} ${fn}`, () => {
      const b = body(file, fn);
      const hits = b.match(new RegExp(`throw writeRefused\\(\\w+, "${fn}"\\)`, "g")) ?? [];
      expect(hits.length).toBe(n);
    });
  }

  it("recording a visit photo throws through it too", () => {
    const mine = readFileSync("src/lib/my-day.functions.ts", "utf8");
    expect(mine).toMatch(/writeRefused\(\w+, "recordVisitPhoto"\)/);
    expect(mine).not.toMatch(/throw new Error\(\w*[Ee]rr(or)?\.message\)/);
  });
});

// Callers that printed error.message now go through readableError.
const CALLERS: Array<[string, RegExp]> = [
  ["components/FranchiseLocationInvites.tsx", /readableError\(e, i18n\.t\("common\.notSaved"\)\)/],
  ["routes/_authenticated/settings.zones.tsx", /Could not re-run detection: \$\{readableError/],
  ["routes/_authenticated/settings.zones.tsx", /Could not fill ZIPs: \$\{readableError/],
  [
    "routes/_authenticated/settings.services.tsx",
    /setFormError\(readableError\(e, i18n\.t\("common\.notSaved"\)\)\)/,
  ],
];
describe("callers do not print the raw message", () => {
  for (const [file, re] of CALLERS) {
    it(file, () => {
      expect(readFileSync(`src/${file}`, "utf8")).toMatch(re);
    });
  }
});

describe("nothing compares the not-saved marker exactly", () => {
  // writeRefused may add ": timeout" after it (a database timeout the offline
  // queue retries), so a caller must look for it with includes.
  it("no source file uses === or !== against WRITE_NOT_SAVED or its text", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = `${dir}/${name}`;
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(name)) files.push(path);
      }
    };
    walk("src");
    const exact =
      /[=!]==\s*(?:WRITE_NOT_SAVED|"write_not_saved")|(?:WRITE_NOT_SAVED|"write_not_saved")\s*[=!]==/;
    expect(files.filter((p) => exact.test(readFileSync(p, "utf8")))).toEqual([]);
  });
});

describe("updateOwnOrg keeps the missing-country-column fallback working (#496)", () => {
  function dbFor(results: Array<{ data: unknown; error: unknown }>) {
    const patches: Array<Record<string, unknown>> = [];
    const db = {
      from: () => ({
        update: (p: Record<string, unknown>) => {
          patches.push(p);
          return {
            eq: () => ({
              select: async () =>
                results[patches.length - 1] ?? { data: [{ id: ID }], error: null },
            }),
          };
        },
      }),
    };
    return { db, patches };
  }
  const MISSING = {
    message: "Could not find the 'country' column of 'organizations' in the schema cache",
    code: "PGRST204",
  };

  it("saves the rest and reports the country as not saved yet", async () => {
    const { db, patches } = dbFor([{ data: null, error: MISSING }]);
    const r = await updateWithCountryFallback({ name: "A", country: "CA" }, (p) =>
      updateOwnOrg(db, ID, p),
    );
    expect(r).toEqual({ countryColumnMissing: true });
    expect(patches).toEqual([{ name: "A", country: "CA" }, { name: "A" }]);
  });

  it("any other database text is still the not-saved marker", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const patch of [{ name: "A", country: "CA" }, { name: "A" }]) {
        const { db } = dbFor([{ data: null, error: { message: SECRET, code: "42501" } }]);
        const e = await updateWithCountryFallback(patch, (p) => updateOwnOrg(db, ID, p)).catch(
          (x: unknown) => x,
        );
        expect(readableError(e, NOT_SAVED)).toBe("That didn't save. Try again in a minute.");
      }
      // a missing column that is not country is database text too
      const { db } = dbFor([
        { data: null, error: { message: 'column "colour" does not exist', code: "42703" } },
      ]);
      const e = await updateOwnOrg(db, ID, { country: "CA", colour: "x" }).catch((x: unknown) => x);
      expect(readableError(e, NOT_SAVED)).toBe("That didn't save. Try again in a minute.");
    } finally {
      log.mockRestore();
    }
  });
});

describe("a role the database refuses at settings.users still gets the role sentence", () => {
  // createOrgInvite's writes throw writeRefused; settings.users reads the
  // error with toastServerError and the fallback below.
  it("an invite the policy refuses reads as the not-allowed sentence, not the fallback", async () => {
    const { serverErrorMessage, NOT_ALLOWED_MESSAGE } = await import("@/lib/server-outcome");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const e = writeRefused(
        {
          message: 'new row violates row-level security policy for table "org_invites"',
          code: "42501",
        },
        "createOrgInvite",
      );
      const fallback = "Couldn't send the invite. Try again.";
      expect(serverErrorMessage(e, { fallback })).toBe(NOT_ALLOWED_MESSAGE);
      expect(readableError(e, NOT_SAVED)).toBe("That didn't save. Try again in a minute.");
      expect(JSON.stringify(log.mock.calls)).not.toContain("org_invites");
      // and every refused write in createOrgInvite goes through that helper
      const src = readFileSync("src/lib/users.functions.ts", "utf8");
      const start = src.indexOf("export const createOrgInvite");
      const body = src.slice(start, src.indexOf("\nexport ", start + 10));
      expect(body.match(/writeRefused\(/g)?.length).toBe(5);
    } finally {
      log.mockRestore();
    }
  });
});
