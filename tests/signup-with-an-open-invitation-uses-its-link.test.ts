// Signup with an open invitation uses its link.
//
// registerAccount creates an account already confirmed. For an address with
// an open invitation it now does that only when the invitation's own link
// token comes with the request, and Get started sends the token it holds.

import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

type CallServerFn = (args: { data: unknown }) => Promise<unknown>;

const state = vi.hoisted(() => ({ adminDb: null as unknown }));

vi.mock("@tanstack/react-start", () => {
  const createServerFn = () => {
    let validate: (data: unknown) => unknown = (data) => data;
    const builder = {
      middleware: () => builder,
      inputValidator: (fn: typeof validate) => {
        validate = fn;
        return builder;
      },
      handler:
        (fn: (args: { data: unknown; context: unknown }) => unknown) =>
        async (args?: { data: unknown }) =>
          fn({ data: validate(args?.data), context: {} }),
    };
    return builder;
  };
  return { createServerFn, createServerOnlyFn: (fn: unknown) => fn };
});
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return state.adminDb;
  },
}));

type Rows = { data: Array<{ token: string }> | null; error: { message: string } | null };

function admin(opts: { staff?: Rows; platform?: Rows }) {
  const seen = { tables: [] as string[], ilike: [] as string[], created: [] as unknown[] };
  const chainFor = (result: Rows) => {
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "gt"]) chain[m] = () => chain;
    chain.ilike = (_col: string, v: string) => (seen.ilike.push(v), chain);
    chain.then = (resolve: (r: Rows) => unknown) => resolve(result);
    return chain;
  };
  const db = {
    from: (t: string) => {
      seen.tables.push(t);
      const none: Rows = { data: [], error: null };
      return chainFor(t === "org_invites" ? (opts.staff ?? none) : (opts.platform ?? none));
    },
    auth: {
      admin: {
        createUser: async (args: unknown) => {
          seen.created.push(args);
          return { data: { user: { id: "u-1" } }, error: null };
        },
      },
    },
  };
  return { db, seen };
}

const FORM = {
  email: "tech_1@x.test",
  password: "Correct-Horse-Battery-9",
  displayName: "Maria Lopez",
};

async function register(data: Record<string, unknown>) {
  const { registerAccount } = await import("@/lib/auth-entry.functions");
  return (registerAccount as unknown as CallServerFn)({ data });
}

describe("registerAccount and open invitations", () => {
  it("creates an account for an address with no open invitation", async () => {
    const a = admin({});
    state.adminDb = a.db;
    await expect(register(FORM)).resolves.toEqual({ ok: true });
    expect(a.seen.created).toHaveLength(1);
    expect(a.seen.tables.sort()).toEqual(["org_invites", "platform_invites"]);
    // `_` is a LIKE wildcard; the address is matched exactly.
    expect(a.seen.ilike).toEqual(["tech\\_1@x.test", "tech\\_1@x.test"]);
  });

  it("refuses an address with an open teammate invitation and no token", async () => {
    const a = admin({ staff: { data: [{ token: "tok-staff-0123456789" }], error: null } });
    state.adminDb = a.db;
    const { INVITATION_LINK_NEEDED } = await import("@/lib/auth-entry.functions");
    await expect(register(FORM)).rejects.toThrow(INVITATION_LINK_NEEDED);
    expect(a.seen.created).toHaveLength(0);
  });

  it("refuses a token that belongs to no open invitation for this address", async () => {
    const a = admin({ staff: { data: [{ token: "tok-staff-0123456789" }], error: null } });
    state.adminDb = a.db;
    await expect(register({ ...FORM, inviteToken: "tok-other-0123456789" })).rejects.toThrow(
      /pending invitation/,
    );
    expect(a.seen.created).toHaveLength(0);
  });

  it("creates the account when the invitation's own token comes with it", async () => {
    const a = admin({ staff: { data: [{ token: "tok-staff-0123456789" }], error: null } });
    state.adminDb = a.db;
    await expect(register({ ...FORM, inviteToken: "tok-staff-0123456789" })).resolves.toEqual({
      ok: true,
    });
    expect(a.seen.created).toHaveLength(1);
  });

  it("treats an open platform invitation the same way", async () => {
    const a = admin({ platform: { data: [{ token: "tok-plat-0123456789" }], error: null } });
    state.adminDb = a.db;
    await expect(register(FORM)).rejects.toThrow(/pending invitation/);
    await expect(register({ ...FORM, inviteToken: "tok-plat-0123456789" })).resolves.toEqual({
      ok: true,
    });
    expect(a.seen.created).toHaveLength(1);
  });

  it("refuses when the lookup fails, rather than creating the account", async () => {
    const a = admin({ staff: { data: null, error: { message: "timeout" } } });
    state.adminDb = a.db;
    await expect(register(FORM)).rejects.toThrow(/Couldn't check that email/);
    expect(a.seen.created).toHaveLength(0);
  });
});

describe("Get started sends the token it holds", () => {
  const gs = read("src/routes/get-started.tsx");

  it("the join screen sends the link's token", () => {
    const join = gs.slice(gs.indexOf("function JoinTeamPage"));
    expect(join).toMatch(/registerAccount\(\{\s*data: \{[^}]*inviteToken: token/);
  });

  it("the new-address paths send the remembered token", () => {
    const page = gs.slice(
      gs.indexOf("function NewBusinessPage"),
      gs.indexOf("function JoinTeamPage"),
    );
    const sends = page.match(/inviteToken: pendingInviteToken\(\) \?\? undefined/g) ?? [];
    expect(sends).toHaveLength(2);
  });
});
