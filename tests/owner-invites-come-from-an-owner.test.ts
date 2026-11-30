// Owner invites come from an owner.
//
// createOrgInvite offers the teammate roles only, so it never makes an owner
// invite, whoever asks. In the database, an owner may write one and an office
// manager may not; the SQL half proves that against the local stack when one
// answers (tests/sql/owner-invites-come-from-an-owner.proof.sql).

/* eslint-disable @typescript-eslint/no-explicit-any -- chainable fakes of the Supabase and TanStack builders */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

vi.setConfig({ testTimeout: 300_000 });

const ROOT = join(import.meta.dirname, "..");
const NAME = "20261130130000_owner-invites-come-from-an-owner";
const MIGRATION = join(ROOT, "supabase/migrations", `${NAME}.sql`);
const ROLLBACK = join(ROOT, "supabase/rollback", `${NAME}.down.sql`);
const PROOF = join(ROOT, "tests/sql/owner-invites-come-from-an-owner.proof.sql");
const DB_URL =
  process.env.WEBHOOKS_PROOF_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54422/postgres";

type Row = Record<string, any>;
const state = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  members: [] as Row[],
  writes: [] as Array<{ table: string; op: string; values: Row | null; filters: Row }>,
  callerRole: "owner",
  callerEmail: "olivia@acme.test" as string | undefined,
}));

function chain(table: string) {
  const filters: Row = {};
  let op = "select";
  let values: Row | null = null;
  const rows = () =>
    (state.tables[table] ?? []).filter((r) =>
      Object.entries(filters).every(([k, v]) => r[k] === v),
    );
  const write = () => state.writes.push({ table, op, values, filters: { ...filters } });
  const api: any = {
    select: () => api,
    eq: (k: string, v: unknown) => ((filters[k] = v), api),
    update: (v: Row) => ((op = "update"), (values = v), api),
    insert: (v: Row) => ((op = "insert"), (values = v), api),
    maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
    single: async () => {
      write();
      return { data: { id: "new-invite", token: "n".repeat(48) }, error: null };
    },
    then: (res: any, rej: any) => {
      if (op !== "select") {
        write();
        return Promise.resolve({ data: null, error: null }).then(res, rej);
      }
      return Promise.resolve({ data: rows(), error: null }).then(res, rej);
    },
  };
  return api;
}
const db = {
  from: (t: string) => chain(t),
  rpc: async (fn: string) =>
    fn === "list_org_users"
      ? { data: state.members, error: null }
      : { data: null, error: { message: `unexpected rpc ${fn}` } },
};

vi.mock("@tanstack/react-start", () => ({
  createServerOnlyFn: (fn: unknown) => fn,
  createServerFn: () => {
    let validate: (d: unknown) => unknown = (d) => d;
    const b: any = {
      middleware: () => b,
      inputValidator: (v: (d: unknown) => unknown) => ((validate = v), b),
      handler:
        (h: (ctx: { data: unknown; context: unknown }) => unknown) =>
        (opts: { data?: unknown } = {}) =>
          h({
            data: validate(opts.data),
            context: {
              supabase: db,
              userId: "owner-1",
              claims: { sub: "owner-1", email: state.callerEmail },
            },
          }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: db }));
vi.mock("@/lib/authz.server", () => ({
  requirePermission: async () => ({ orgId: "org-a", role: state.callerRole }),
  resolveCaller: async () => ({ orgId: "org-a", role: state.callerRole }),
}));
vi.mock("@/lib/team-size.server", () => ({ assertRoomForAnotherUser: async () => {} }));
const sent = vi.hoisted(() => [] as Array<{ email: string; role: string; token?: string }>);
vi.mock("@/lib/invite-email.server", () => ({
  sendInviteEmail: async (_org: string, email: string, role: string, token?: string) => {
    sent.push({ email, role, token });
    return true;
  },
}));
vi.mock("@/lib/app-origin", () => ({ appUrl: (p: string) => `https://app.test${p}` }));

beforeEach(() => {
  state.writes = [];
  state.callerEmail = "olivia@acme.test";
  state.members = [{ email: "olivia@acme.test", role: "owner", active: true }];
  state.tables = {
    organizations: [{ id: "org-a", name: "Acme Scoops", slug: "acme" }],
    org_invites: [],
  };
});

const invite = async (role: string) => {
  const { createOrgInvite } = await import("@/lib/users.functions");
  return (createOrgInvite as any)({ data: { email: "new@acme.test", role } });
};

describe("createOrgInvite and the owner role", () => {
  it.each(["owner", "office_manager"])(
    "makes no owner invite for a caller who is %s",
    async (c) => {
      state.callerRole = c;
      await expect((async () => invite("owner"))()).rejects.toThrow(/invalid/i);
      expect(state.writes).toEqual([]);
    },
  );

  it.each(["tech", "dispatcher", "office_manager"])(
    "an office manager still invites a %s",
    async (role) => {
      state.callerRole = "office_manager";
      await expect(invite(role)).resolves.toMatchObject({ id: "new-invite", resent: false });
      expect(state.writes).toMatchObject([{ op: "insert", values: { role } }]);
    },
  );
});

function findPsql(): string | null {
  for (const p of [
    "psql",
    "/opt/homebrew/opt/libpq/bin/psql",
    "/opt/homebrew/opt/postgresql@18/bin/psql",
    "/opt/homebrew/opt/postgresql@17/bin/psql",
    "/usr/local/opt/libpq/bin/psql",
  ]) {
    const r = spawnSync(p, ["--version"], { encoding: "utf8" });
    if (r.status === 0) return p;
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
  console.warn(
    `\n  SKIPPED: the owner-invite proofs did NOT run. ${psql ? `No database answered at ${DB_URL}.` : "psql was not found."}\n` +
      "  Start the local stack (supabase start) or set WEBHOOKS_PROOF_DB_URL to run them.\n",
  );
}

describe.skipIf(!reachable)("owner invites, in a real database", () => {
  it("an owner writes one, an office manager does not, other roles are unchanged", () => {
    const r = spawnSync(
      psql!,
      [DB_URL, "-X", "-v", `migration=${MIGRATION}`, "-v", `rollback=${ROLLBACK}`, "-f", PROOF],
      { encoding: "utf8", timeout: 300_000 },
    );
    const out = `${r.stdout}\n${r.stderr}`;
    expect(r.status, out).toBe(0);
    expect(out).not.toMatch(/PROOF FAILED/);
    expect(out.match(/NOTICE:\s+ok: /g)?.length, out).toBe(6);
    expect(out).toMatch(/ALL OWNER-INVITE PROOFS PASSED/);
  });
});
