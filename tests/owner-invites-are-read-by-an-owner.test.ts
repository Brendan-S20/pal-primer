// Owner invites are read by an owner.
//
// An owner invite's code is enough to join as an owner. The server functions
// give no owner invite, code or link to anyone else; the SQL half proves the
// database rule against the local stack when one answers
// (tests/sql/owner-invites-are-read-by-an-owner.proof.sql).

/* eslint-disable @typescript-eslint/no-explicit-any -- chainable fakes of the Supabase and TanStack builders */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

vi.setConfig({ testTimeout: 300_000 });

const ROOT = join(import.meta.dirname, "..");
const NAME = "20261130150000_owner-invites-are-read-by-an-owner";
const MIGRATION = join(ROOT, "supabase/migrations", `${NAME}.sql`);
const ROLLBACK = join(ROOT, "supabase/rollback", `${NAME}.down.sql`);
const PROOF = join(ROOT, "tests/sql/owner-invites-are-read-by-an-owner.proof.sql");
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
    order: () => api,
    limit: () => api,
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

const row = (id: string, email: string, role: string, token: string): Row => ({
  id,
  organization_id: "org-a",
  email,
  role,
  token,
  status: "pending",
  created_at: "2026-11-30T00:00:00Z",
  expires_at: "2099-01-01T00:00:00Z",
});
const OWNER_ID = "0b000000-0000-4000-8000-000000000001";
const TECH_ID = "0b000000-0000-4000-8000-000000000002";
const OWNER_TOKEN = "o".repeat(48);
const TECH_TOKEN = "t".repeat(48);

beforeEach(() => {
  state.writes = [];
  sent.length = 0;
  state.callerEmail = "olivia@acme.test";
  state.members = [{ email: "olivia@acme.test", role: "owner", active: true }];
  state.tables = {
    organizations: [{ id: "org-a", name: "Acme Scoops", slug: "acme" }],
    org_invites: [
      row(OWNER_ID, "next@acme.test", "owner", OWNER_TOKEN),
      row(TECH_ID, "tess@acme.test", "tech", TECH_TOKEN),
    ],
  };
});

const call = async (name: string, data?: unknown) => {
  const fns = (await import("@/lib/users.functions")) as any;
  return fns[name]({ data });
};

describe("an office manager and an owner invite", () => {
  beforeEach(() => {
    state.callerRole = "office_manager";
  });

  it("the list has no owner invite, so no link to it", async () => {
    const out = await call("listOrgInvites");
    expect(out.invites.map((i: Row) => i.id)).toEqual([TECH_ID]);
    expect(JSON.stringify(out)).not.toContain(OWNER_TOKEN);
    expect(out.invites[0].link).toContain(TECH_TOKEN);
  });

  it("resend answers as for an invite that is not there, and writes and sends nothing", async () => {
    await expect(call("resendOrgInvite", { id: OWNER_ID })).rejects.toThrow("Invite not found");
    expect(state.writes).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("inviting that address asks nothing about the owner invite and leaves it alone", async () => {
    const out = await call("createOrgInvite", { email: "next@acme.test", role: "tech" });
    expect(out).toMatchObject({ id: "new-invite", resent: false });
    expect(JSON.stringify(out)).not.toContain(OWNER_TOKEN);
    expect(state.writes).toMatchObject([{ op: "insert", values: { role: "tech" } }]);
  });
});

describe("an owner and an owner invite", () => {
  beforeEach(() => {
    state.callerRole = "owner";
  });

  it("is listed with its link, and can be resent", async () => {
    const out = await call("listOrgInvites");
    expect(out.invites.map((i: Row) => i.id)).toEqual([OWNER_ID, TECH_ID]);
    expect(out.invites[0].link).toContain(OWNER_TOKEN);
    await expect(call("resendOrgInvite", { id: OWNER_ID })).resolves.toMatchObject({ ok: true });
    expect(sent).toMatchObject([{ role: "owner", token: OWNER_TOKEN }]);
  });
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
    `\n  SKIPPED: the owner-invite read proofs did NOT run. ${psql ? `No database answered at ${DB_URL}.` : "psql was not found."}\n` +
      "  Start the local stack (supabase start) or set WEBHOOKS_PROOF_DB_URL to run them.\n",
  );
}

describe.skipIf(!reachable)("owner invite reads, in a real database", () => {
  it("an owner reads one, an office manager does not, accepting is unchanged", () => {
    const r = spawnSync(
      psql!,
      [DB_URL, "-X", "-v", `migration=${MIGRATION}`, "-v", `rollback=${ROLLBACK}`, "-f", PROOF],
      { encoding: "utf8", timeout: 300_000 },
    );
    const out = `${r.stdout}\n${r.stderr}`;
    expect(r.status, out).toBe(0);
    expect(out).not.toMatch(/PROOF FAILED/);
    expect(out.match(/NOTICE:\s+ok: /g)?.length, out).toBe(7);
    expect(out).toMatch(/ALL OWNER-INVITE-READ PROOFS PASSED/);
  });
});
