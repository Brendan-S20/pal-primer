// An invite may carry a name, and a deploy ahead of its column breaks nothing
// (#1030). org_invites.invitee_name is added by 20261128120100. Until that has
// run, inviting, reading a link and listing invites must work as before. The
// screens are tests/an-invite-name-reaches-the-join-screen-1030.test.tsx.
//
// No invite is sent: the mail module is a fake.

/* eslint-disable @typescript-eslint/no-explicit-any -- chainable fakes of the Supabase and TanStack builders */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;
const state = vi.hoisted(() => ({
  hasColumn: true,
  invites: [] as Row[],
  emails: 0,
}));
const missing = {
  code: "PGRST204",
  message: "Could not find the 'invitee_name' column of 'org_invites' in the schema cache",
};

function chain(table: string) {
  const filters: Array<[string, unknown]> = [];
  let op = "select";
  let values: Row = {};
  let cols = "*";
  const rows = () => {
    if (table === "organizations") return [{ id: "org-a", name: "Acme Scoops", slug: "acme" }];
    if (table !== "org_invites") return [];
    return state.invites.filter((r) => filters.every(([k, v]) => r[k] === v));
  };
  const run = () => {
    // Naming a column that is not there fails the whole statement.
    const named = cols.includes("invitee_name") || "invitee_name" in values;
    if (table === "org_invites" && named && !state.hasColumn) {
      return { data: null, error: missing };
    }
    if (op === "insert") {
      const row = { id: "new-invite", status: "pending", ...values };
      state.invites.push(row);
      return { data: [row], error: null };
    }
    if (op === "update") {
      const hit = rows();
      hit.forEach((r) => Object.assign(r, values));
      return { data: hit, error: null };
    }
    return { data: rows().map((r) => ({ ...r })), error: null };
  };
  const one = async () => {
    const r = run();
    return { data: r.data?.[0] ?? null, error: r.error };
  };
  const api: any = {
    select: (c = "*") => ((cols = c), api),
    eq: (k: string, v: unknown) => (filters.push([k, v]), api),
    order: () => api,
    limit: () => api,
    update: (v: Row) => ((op = "update"), (values = v), api),
    insert: (v: Row) => ((op = "insert"), (values = v), api),
    maybeSingle: one,
    single: one,
    then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
  };
  return api;
}
const db = {
  from: (t: string) => chain(t),
  rpc: async (fn: string) =>
    fn === "list_org_users"
      ? { data: [], error: null }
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
        async (opts: { data?: unknown } = {}) =>
          h({
            data: validate(opts.data),
            context: {
              supabase: db,
              userId: "owner-1",
              claims: { sub: "owner-1", email: "olivia@acme.test" },
            },
          }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: db }));
vi.mock("@/lib/authz.server", () => ({
  requirePermission: async () => ({ orgId: "org-a", role: "owner" }),
  resolveCaller: async () => ({ orgId: "org-a", role: "owner" }),
}));
vi.mock("@/lib/team-size.server", () => ({ assertRoomForAnotherUser: async () => {} }));
vi.mock("@/lib/invite-email.server", () => ({
  sendInviteEmail: async () => (state.emails++, true),
}));
vi.mock("@/lib/app-origin", () => ({ appUrl: (p: string) => `https://app.test${p}` }));

const TOKEN = "t".repeat(48);
const pending = (over: Row = {}): Row => ({
  id: "00000000-0000-4000-8000-000000000001",
  organization_id: "org-a",
  email: "pat@example.com",
  role: "tech",
  status: "pending",
  token: TOKEN,
  expires_at: new Date(Date.now() + 3 * 86_400_000).toISOString(),
  created_at: "2026-11-01T10:00:00Z",
  ...over,
});

beforeEach(() => {
  state.hasColumn = true;
  state.invites = [];
  state.emails = 0;
});

const invite = async (data: Row) => {
  const { createOrgInvite } = await import("@/lib/users.functions");
  return (createOrgInvite as any)({ data });
};
const list = async () => {
  const { listOrgInvites } = await import("@/lib/users.functions");
  return (listOrgInvites as any)();
};
const lookup = async () => {
  const { lookupInviteByToken } = await import("@/lib/platform-onboarding.functions");
  return (lookupInviteByToken as any)({ data: { token: TOKEN } });
};
// platform_invites is read first and has no row for a teammate's link.
const NEW = { email: "new@acme.test", role: "tech" };

describe("sending an invite with a name", () => {
  it("keeps the name, tidied", async () => {
    await invite({ ...NEW, name: "  Jordan \n  Reyes  " });
    expect(state.invites[0]).toMatchObject({ email: NEW.email, invitee_name: "Jordan Reyes" });
  });

  it("is optional: nothing or spaces writes no name", async () => {
    await invite({ ...NEW, name: "   " });
    expect(state.invites[0]).not.toHaveProperty("invitee_name");
  });

  it("refuses a name over 80 characters before writing anything", async () => {
    await expect(invite({ ...NEW, name: "x".repeat(81) })).rejects.toThrow();
    expect(state.invites).toHaveLength(0);
    expect(state.emails).toBe(0);
  });

  it("before the column exists, the invite is still made, without the name", async () => {
    state.hasColumn = false;
    await expect(invite({ ...NEW, name: "Jordan" })).resolves.toMatchObject({ id: "new-invite" });
    expect(state.invites).toHaveLength(1);
    expect(state.invites[0]).not.toHaveProperty("invitee_name");
  });

  it("sending again keeps the old name unless a new one is typed", async () => {
    state.invites = [pending({ invitee_name: "Pat" })];
    await invite({ email: "pat@example.com", role: "tech" });
    expect(state.invites[0].invitee_name).toBe("Pat");
    await invite({ email: "pat@example.com", role: "tech", name: "Patricia" });
    expect(state.invites[0].invitee_name).toBe("Patricia");
    expect(state.invites).toHaveLength(1);
  });

  it("before the column exists, sending again with a name still sends", async () => {
    state.hasColumn = false;
    state.invites = [pending()];
    await expect(
      invite({ email: "pat@example.com", role: "tech", name: "Pat" }),
    ).resolves.toMatchObject({ resent: true });
  });
});

describe("the link and the pending list", () => {
  it("the join screen is given the name", async () => {
    state.invites = [pending({ invitee_name: "Jordan Reyes" })];
    await expect(lookup()).resolves.toMatchObject({ ok: true, invitee_name: "Jordan Reyes" });
  });

  it("a link that can no longer be used gives no name away", async () => {
    state.invites = [pending({ invitee_name: "Jordan Reyes", status: "revoked" })];
    const r = await lookup();
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("Jordan");
  });

  it("before the column exists, a link still works", async () => {
    state.hasColumn = false;
    state.invites = [pending()];
    await expect(lookup()).resolves.toMatchObject({
      ok: true,
      email: "pat@example.com",
      invitee_name: null,
    });
  });

  it("the list carries the name and never the token or another column", async () => {
    state.invites = [pending({ invitee_name: "Jordan", invited_by: "owner-1" })];
    const { invites } = await list();
    expect(invites[0].invitee_name).toBe("Jordan");
    expect(Object.keys(invites[0]).sort()).toEqual([
      "accepted_at",
      "created_at",
      "email",
      "expires_at",
      "id",
      "invitee_name",
      "link",
      "role",
      "status",
    ]);
  });
});
