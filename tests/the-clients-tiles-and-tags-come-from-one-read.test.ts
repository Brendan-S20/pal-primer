// #900: a cold /clients load asked for the tiles and the tags with ten
// requests (four counts, five pages of tags, the open invoices). The database
// function public.clients_summary (20261203010000) answers all of it in one.
//
// What this pins, on the app's side:
//   * with the function, the page's tiles and tags come from ONE rpc made with
//     the person's own client, and no table is read;
//   * without it (the migration not applied yet) the page reads the tables as
//     before, and does not ask again for two minutes;
//   * a refusal stays a refusal, and a failure or a shape the page does not
//     know is thrown, never answered by reading the tables or shown as zeros.
// And on the migration's side, the guards that make SECURITY DEFINER safe.
// The behaviour of the SQL itself is proved by
// tests/sql/the-clients-tiles-and-tags-come-from-one-read.proof.sql.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const state = vi.hoisted(() => ({
  rpc: null as any,
  tableRead: null as any,
  role: "owner",
}));

vi.mock("@tanstack/react-start", () => ({
  createServerOnlyFn: (fn: unknown) => fn,
  createServerFn: () => {
    const b: any = {
      middleware: () => b,
      inputValidator: () => b,
      handler: (h: any) => (input: any) =>
        h({
          data: input?.data,
          context: { supabase: { rpc: state.rpc }, userId: "owner-user" },
        }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/authz.server", () => ({
  resolveCaller: async () => ({ orgId: "org-1", role: state.role }),
  requirePermission: async () => ({ orgId: "org-1", role: state.role }),
}));
// The service-role client is what the table reads use. Reading a table with it
// here is the signal that the fallback ran.
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      state.tableRead(table);
      throw new Error("TABLE_READ");
    },
  },
}));

const root = join(import.meta.dirname, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");
const MIGRATION =
  "supabase/migrations/20261203010000_the-clients-tiles-and-tags-come-from-one-read.sql";

/** A fresh module each time: the function's "not there yet" memory is module state. */
async function summary() {
  vi.resetModules();
  const m = await import("@/lib/clients.functions");
  return m.listClientsSummary();
}

const ANSWER = {
  total: 5001,
  active: 4000,
  at_risk: 12,
  no_plan: 40,
  outstanding_clients: 3,
  owed_total_cents: 123456,
  tag_spellings: { weekly: ["Weekly", "weekly"], dog: ["Dog"] },
};

beforeEach(() => {
  state.role = "owner";
  state.tableRead = vi.fn();
  state.rpc = vi.fn(async () => ({ data: ANSWER, error: null }));
});

describe("the summary from the database function", () => {
  it("is one rpc, made with the person's own client, and reads no table", async () => {
    const got = await summary();
    expect(state.rpc).toHaveBeenCalledTimes(1);
    const [name, args] = state.rpc.mock.calls[0];
    expect(name).toBe("clients_summary");
    expect(args._org_id).toBe("org-1");
    expect(args._today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(args._at_risk_score).toBe(60);
    expect(state.tableRead).not.toHaveBeenCalled();
    expect(got).toEqual({
      stats: {
        total: 5001,
        active: 4000,
        outstanding: 3,
        owedTotal: 123456,
        atRisk: 12,
        noPlan: 40,
      },
      tags: ["Dog", "Weekly"],
      tagSpellings: { weekly: ["Weekly", "weekly"], dog: ["Dog"] },
    });
  });

  it("asks for the caller's own organization only, whatever the role", async () => {
    state.role = "dispatcher";
    await summary();
    expect(state.rpc.mock.calls[0][1]._org_id).toBe("org-1");
  });

  it("falls back to the table reads when the database has no such function, and then stops asking", async () => {
    state.rpc = vi.fn(async () => ({
      data: null,
      error: { code: "PGRST202", message: "not found" },
    }));
    vi.resetModules();
    const { listClientsSummary } = await import("@/lib/clients.functions");
    await expect(listClientsSummary()).rejects.toThrow("TABLE_READ");
    expect(state.rpc).toHaveBeenCalledTimes(1);
    expect(state.tableRead).toHaveBeenCalledWith("clients");
    await expect(listClientsSummary()).rejects.toThrow("TABLE_READ");
    expect(
      state.rpc,
      "a second cold load must not spend a failed request first",
    ).toHaveBeenCalledTimes(1);
  });

  it("also falls back on Postgres's own undefined_function", async () => {
    state.rpc = vi.fn(async () => ({
      data: null,
      error: { code: "42883", message: "does not exist" },
    }));
    await expect(summary()).rejects.toThrow("TABLE_READ");
  });

  it("keeps a refusal a refusal, and does not read the tables to get round it", async () => {
    state.rpc = vi.fn(async () => ({ data: null, error: { code: "42501", message: "Forbidden" } }));
    await expect(summary()).rejects.toThrow("Not authorized");
    expect(state.tableRead).not.toHaveBeenCalled();
  });

  it("throws any other failure instead of reading the tables a second way", async () => {
    state.rpc = vi.fn(async () => ({
      data: null,
      error: { code: "57014", message: "statement timeout" },
    }));
    await expect(summary()).rejects.toThrow("statement timeout");
    expect(state.tableRead).not.toHaveBeenCalled();
  });

  it.each([
    ["no answer", null],
    ["a missing count", { ...ANSWER, total: undefined }],
    ["a count that is not a number", { ...ANSWER, owed_total_cents: "lots" }],
    ["spellings that are a list", { ...ANSWER, tag_spellings: ["Dog"] }],
    ["no spellings", { ...ANSWER, tag_spellings: undefined }],
  ])("does not show %s as zeros", async (_name, data) => {
    state.rpc = vi.fn(async () => ({ data, error: null }));
    await expect(summary()).rejects.toThrow("unexpected answer");
    expect(state.tableRead).not.toHaveBeenCalled();
  });

  it("keeps at most twenty spellings of a tag", async () => {
    const many = Array.from({ length: 30 }, (_, i) => `T${i}`);
    state.rpc = vi.fn(async () => ({
      data: { ...ANSWER, tag_spellings: { t: many } },
      error: null,
    }));
    const got = await summary();
    expect(got.tagSpellings.t).toHaveLength(20);
  });
});

describe("the migration is a safe SECURITY DEFINER function, and a file only", () => {
  const sql = read(MIGRATION);
  const code = sql
    .split("\n")
    .filter((l) => !/^\s*--/.test(l))
    .join("\n");

  it("checks who is asking before it reads anything", () => {
    const body = code.slice(code.indexOf("BEGIN"), code.indexOf("$fn$;"));
    const guard = body.indexOf("has_permission(_uid, _org_id, 'view_client_directory')");
    expect(guard, "the directory permission is not checked").toBeGreaterThan(-1);
    expect(body.indexOf("auth.uid()") > -1 || code.includes("auth.uid()")).toBe(true);
    expect(code).toMatch(/_uid\s+IS\s+NULL/);
    expect(body.indexOf("FROM public.clients"), "reads a table before the guard").toBeGreaterThan(
      guard,
    );
    expect(body.indexOf("FROM public.invoices"), "reads invoices before the guard").toBeGreaterThan(
      guard,
    );
  });

  it("scopes every table read to the organization it was asked about", () => {
    for (const table of ["clients", "invoices"]) {
      const re = new RegExp(`FROM public\\.${table}[\\s\\S]{0,400}?organization_id = _org_id`, "g");
      expect(code.match(re)?.length ?? 0, `${table} reads are not all scoped`).toBeGreaterThan(0);
    }
    expect(code.match(/FROM public\.clients/g)?.length).toBe(
      code.match(/c\.organization_id = _org_id/g)?.length,
    );
  });

  it("gives invoice figures only to those who may see invoices", () => {
    expect(code).toMatch(/has_permission\(_uid, _org_id, 'manage_client_billing'\)/);
    expect(code).toMatch(/has_permission\(_uid, _org_id, 'view_financials'\)/);
    expect(code).toMatch(/IF _sees_invoices THEN/);
  });

  it("pins its search path and writes nothing", () => {
    expect(code).toMatch(/SECURITY DEFINER\s+SET search_path = pg_catalog, public/);
    expect(code).toMatch(/\bSTABLE\b/);
    expect(code).not.toMatch(/\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP TABLE|ALTER TABLE)\b/i);
  });

  it("is revoked from PUBLIC and anon and granted to signed-in people", () => {
    expect(code).toMatch(
      /REVOKE ALL ON FUNCTION public\.clients_summary\(uuid, date, integer\) FROM PUBLIC, anon;/,
    );
    expect(code).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.clients_summary\(uuid, date, integer\) TO authenticated;/,
    );
    expect(code).not.toMatch(/TO[^;]*\banon\b/);
  });

  it("is proposed, not applied: nothing in the app or scripts runs it", () => {
    expect(sql).toMatch(/PROPOSED MIGRATION\. File only/);
    expect(
      read(
        "supabase/rollback/20261203010000_the-clients-tiles-and-tags-come-from-one-read.down.sql",
      ),
    ).toMatch(/DROP FUNCTION IF EXISTS public\.clients_summary\(uuid, date, integer\)/);
  });

  it("the app asks for the function with the arguments the migration declares", () => {
    const app = read("src/lib/clients.functions.ts");
    for (const arg of ["_org_id", "_today", "_at_risk_score"]) {
      expect(sql).toContain(arg);
      expect(app).toContain(arg);
    }
    expect(sql).toMatch(/_at_risk_score integer DEFAULT 60/);
    expect(app).toMatch(/const AT_RISK_SCORE = 60;/);
  });
});

// ---- the migration's files, and the proof in a real database ----
vi.setConfig({ testTimeout: 300_000 });

const ROOT_DIR = join(__dirname, "..");
const NAME = "the-clients-tiles-and-tags-come-from-one-read";
const VERSION = "20261203010000";
const PROOF = join(ROOT_DIR, "tests/sql/the-clients-tiles-and-tags-come-from-one-read.proof.sql");

describe("the clients_summary migration, as files", () => {
  it("has its migration, rollback, proof and CI wrapper, and says it is not applied", () => {
    for (const f of [
      join(ROOT_DIR, `supabase/migrations/${VERSION}_${NAME}.sql`),
      join(ROOT_DIR, `supabase/rollback/${VERSION}_${NAME}.down.sql`),
      PROOF,
      join(ROOT_DIR, `supabase/proofs/${VERSION}-${NAME}.sql`),
    ]) {
      expect(existsSync(f), f).toBe(true);
    }
    expect(
      readFileSync(join(ROOT_DIR, `supabase/migrations/${VERSION}_${NAME}.sql`), "utf8"),
    ).toMatch(/PROPOSED MIGRATION/);
  });
});

const DB_URL =
  process.env.WEBHOOKS_PROOF_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54422/postgres";

function findPsql(): string | null {
  for (const p of [
    "psql",
    "/opt/homebrew/opt/libpq/bin/psql",
    "/opt/homebrew/opt/postgresql@17/bin/psql",
  ]) {
    if (spawnSync(p, ["--version"], { encoding: "utf8" }).status === 0) return p;
  }
  return null;
}
const psql = findPsql();
const reachable =
  !!psql &&
  spawnSync(psql, [DB_URL, "-XAtc", "select 1"], {
    encoding: "utf8",
    timeout: 5_000,
  }).stdout?.trim() === "1";
if (!reachable) {
  console.warn(`\n  SKIPPED: the ${NAME} proof did NOT run (no database at ${DB_URL}).\n`);
}

describe.skipIf(!reachable)("the clients_summary migration, in a real database", () => {
  it("answers for a member, refuses a stranger and anon, and hides invoices without billing rights", () => {
    const r = spawnSync(psql!, [DB_URL, "-X", "-f", PROOF], { encoding: "utf8", timeout: 300_000 });
    const out = `${r.stdout}\n${r.stderr}`;
    expect(r.status, out).toBe(0);
    expect(out).not.toMatch(/PROOF FAILED|PROOF INCONCLUSIVE/);
    expect(out).toMatch(/ALL CLIENTS SUMMARY PROOFS PASSED/);
  });
});
