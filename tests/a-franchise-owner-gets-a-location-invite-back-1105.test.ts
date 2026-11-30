// A franchise owner gets a location's invitation back (#1105).
//
// When a location's invite email failed, its link lived only in page memory.
// The franchise side now lists each location's pending invitations, copies one
// invitation's link on demand, and resends one. The parent reads its
// locations' invitations with the service role, so these tests pin the fences
// written in code: the caller's org comes from the gate, a location counts only
// if it is that org's child, an invitation only if it is that location's and
// pending, the list carries no tokens, and every refusal reads the same.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PARENT = "11111111-1111-4111-8111-111111111111";
const OTHER_PARENT = "22222222-2222-4222-8222-222222222222";
const CHILD = "33333333-3333-4333-8333-333333333333";
const STRANGER = "44444444-4444-4444-8444-444444444444";
const INV = "55555555-5555-4555-8555-555555555555";
const INV_OTHER = "66666666-6666-4666-8666-666666666666";
const INV_ACCEPTED = "77777777-7777-4777-8777-777777777777";
const INV_EXPIRED = "88888888-8888-4888-8888-888888888888";
const INV_STAFF = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const INV_NULL = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PARENT_OWNER = "parent-owner";
const OTHER_OWNER = "other-parent-owner";
const CHILD_OWNER = "child-owner";
const STAFF_TOKEN = "c".repeat(48);
const NULL_TOKEN = "d".repeat(48);
const TOKEN = "deadbeefcafef00d0123456789abcdef0123456789abcdef";
// provision_franchise_location writes a location and its invites in one
// transaction, so they share now(): the same created_at, to the microsecond.
const PARENT_JOINED = "2026-01-05T09:00:00.000001+00:00";
const OPENED = "2026-03-01T15:04:05.123456+00:00";
const STRANGER_OPENED = "2026-03-02T08:00:00.654321+00:00";
const LATER = "2026-04-10T12:00:00.5+00:00";

type Row = Record<string, any>;
type Tables = Record<string, Row[]>;

const state = vi.hoisted(() => ({
  db: null as any,
  callerOrg: "",
  gate: [] as string[],
}));

vi.mock("@tanstack/react-start", () => {
  const createServerFn = () => {
    let validate: (data: unknown) => unknown = (data) => data;
    const builder = {
      middleware: () => builder,
      inputValidator: (fn: typeof validate) => ((validate = fn), builder),
      handler:
        (fn: (args: { data: unknown; context: unknown }) => unknown) =>
        async (args?: { data: unknown }) =>
          fn({ data: validate(args?.data), context: { userId: "parent-owner", supabase: {} } }),
    };
    return builder;
  };
  return { createServerFn, createServerOnlyFn: (fn: unknown) => fn };
});
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/authz.server", () => ({
  requirePermission: async (_s: unknown, _u: unknown, perm: string) => {
    state.gate.push(`perm:${perm}`);
    return { orgId: state.callerOrg, role: "owner" };
  },
}));
vi.mock("@/lib/entitlements.server", () => ({
  requireEntitlement: async (orgId: string, key: string) => {
    state.gate.push(`ent:${orgId}:${key}`);
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return state.db;
  },
}));

/** An in-memory service-role client: eq/in filter, select picks columns. */
function fakeDb(tables: Tables) {
  const writes = { updates: [] as Row[], inserts: [] as Array<{ table: string; row: Row }> };
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let cols: string[] | null = null;
    let patch: Row | null = null;
    const rows = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
    const pick = (r: Row) =>
      cols ? Object.fromEntries(cols.filter((c) => c in r).map((c) => [c, r[c]])) : { ...r };
    const run = () => {
      if (patch) {
        for (const r of rows()) {
          Object.assign(r, patch);
          writes.updates.push({ ...patch, id: r.id });
        }
        return { data: null, error: null };
      }
      return { data: rows().map(pick), error: null };
    };
    const q: any = {
      select: (c: string) => ((cols = c === "*" ? null : c.split(",").map((s) => s.trim())), q),
      eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
      in: (c: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[c])), q),
      is: (c: string, v: unknown) => (filters.push((r) => (r[c] ?? null) === v), q),
      order: () => q,
      limit: () => q,
      update: (p: Row) => ((patch = p), q),
      insert: async (row: Row) => (writes.inserts.push({ table, row }), { error: null }),
      maybeSingle: async () => ({ data: rows().map(pick)[0] ?? null, error: null }),
      then: (resolve: (r: unknown) => unknown) => resolve(run()),
    };
    return q;
  };
  return { db: { from }, writes, tables };
}

const future = () => new Date(Date.now() + 5 * 86400_000).toISOString();
const past = () => new Date(Date.now() - 86400_000).toISOString();

function world() {
  return fakeDb({
    organizations: [
      {
        id: PARENT,
        name: "Scoop Troop",
        slug: "scoop-troop",
        parent_organization_id: null,
        created_at: PARENT_JOINED,
        deleted_at: null,
      },
      {
        id: CHILD,
        name: "North Austin",
        slug: "north-austin",
        parent_organization_id: PARENT,
        created_at: OPENED,
        deleted_at: null,
      },
      {
        id: STRANGER,
        name: "Someone Else",
        slug: "someone-else",
        parent_organization_id: OTHER_PARENT,
        created_at: STRANGER_OPENED,
        deleted_at: null,
      },
    ],
    user_roles: [
      { user_id: PARENT_OWNER, organization_id: PARENT, role: "owner", created_at: PARENT_JOINED },
      {
        user_id: OTHER_OWNER,
        organization_id: OTHER_PARENT,
        role: "owner",
        created_at: PARENT_JOINED,
      },
      { user_id: CHILD_OWNER, organization_id: CHILD, role: "owner", created_at: OPENED },
    ],
    org_invites: [
      {
        id: INV,
        organization_id: CHILD,
        email: "owner@north.test",
        role: "owner",
        status: "pending",
        invited_by: PARENT_OWNER,
        token: TOKEN,
        created_at: OPENED,
        expires_at: future(),
      },
      {
        id: INV_OTHER,
        organization_id: STRANGER,
        email: "x@else.test",
        role: "owner",
        status: "pending",
        invited_by: OTHER_OWNER,
        token: "f".repeat(48),
        created_at: STRANGER_OPENED,
        expires_at: future(),
      },
      {
        id: INV_ACCEPTED,
        organization_id: CHILD,
        email: "done@north.test",
        role: "tech",
        status: "accepted",
        invited_by: PARENT_OWNER,
        token: "a".repeat(48),
        created_at: OPENED,
        expires_at: future(),
      },
      {
        id: INV_EXPIRED,
        organization_id: CHILD,
        email: "late@north.test",
        role: "tech",
        status: "pending",
        invited_by: PARENT_OWNER,
        token: "b".repeat(48),
        created_at: OPENED,
        expires_at: past(),
      },
      // The location's own owner invited a tech later: not the franchise's.
      {
        id: INV_STAFF,
        organization_id: CHILD,
        email: "tech@north.test",
        role: "tech",
        status: "pending",
        invited_by: CHILD_OWNER,
        token: STAFF_TOKEN,
        created_at: LATER,
        expires_at: future(),
      },
      // Nobody recorded as the sender.
      {
        id: INV_NULL,
        organization_id: CHILD,
        email: "nobody@north.test",
        role: "tech",
        status: "pending",
        invited_by: null,
        token: NULL_TOKEN,
        created_at: OPENED,
        expires_at: future(),
      },
    ],
  });
}

type Call = (args?: { data: unknown }) => Promise<any>;
const fns = async () => {
  const m = await import("@/lib/franchise-invites.functions");
  return {
    list: m.listFranchiseLocationInvites as unknown as Call,
    link: m.getFranchiseLocationInviteLink as unknown as Call,
    resend: m.resendFranchiseLocationInvite as unknown as Call,
    NOT_FOUND: m.FRANCHISE_INVITE_NOT_FOUND,
  };
};

let sent: Array<{ to: string[]; text: string }> = [];

beforeEach(() => {
  state.callerOrg = PARENT;
  state.gate = [];
  sent = [];
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body));
      return new Response("{}", { status: 200 });
    }),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the gate", () => {
  it("every call runs manage_franchise then franchise_structure on the caller's org", async () => {
    const w = world();
    state.db = w.db;
    const { list, link, resend } = await fns();
    for (const call of [
      () => list(),
      () => link({ data: { locationId: CHILD, inviteId: INV } }),
      () => resend({ data: { locationId: CHILD, inviteId: INV } }),
    ]) {
      state.gate = [];
      await call();
      expect(state.gate).toEqual(["perm:manage_franchise", `ent:${PARENT}:franchise_structure`]);
    }
  });

  it("ignores an organization id sent in the input", async () => {
    state.db = world().db;
    const { list } = await fns();
    const r = await list({ data: { orgId: OTHER_PARENT } });
    expect(r.invites.map((i: any) => i.id)).not.toContain(INV_OTHER);
  });
});

describe("listFranchiseLocationInvites", () => {
  it("lists only this franchise's locations' pending invitations", async () => {
    state.db = world().db;
    const { list } = await fns();
    const { invites } = await list();
    expect(invites.map((i: any) => i.id).sort()).toEqual([INV, INV_EXPIRED].sort());
    const expired = invites.find((i: any) => i.id === INV_EXPIRED);
    expect(expired.expired).toBe(true);
    expect(invites.find((i: any) => i.id === INV).locationName).toBe("North Austin");
  });

  it("carries no token and no link", async () => {
    state.db = world().db;
    const { list } = await fns();
    const { invites } = await list();
    const json = JSON.stringify(invites);
    expect(json).not.toContain(TOKEN);
    expect(json).not.toContain("/invite/");
    for (const i of invites) {
      expect(i).not.toHaveProperty("token");
      expect(i).not.toHaveProperty("link");
    }
  });

  it("a different franchise sees none of them", async () => {
    state.callerOrg = OTHER_PARENT;
    state.db = world().db;
    const { list } = await fns();
    const { invites } = await list();
    expect(invites.map((i: any) => i.id)).toEqual([INV_OTHER]);
  });
});

describe("getFranchiseLocationInviteLink", () => {
  it("returns the one invitation's link", async () => {
    state.db = world().db;
    const { link } = await fns();
    const r = await link({ data: { locationId: CHILD, inviteId: INV } });
    expect(r.link).toMatch(new RegExp(`/invite/${TOKEN}$`));
  });

  it("refuses, as not found, every case it may not act on", async () => {
    state.db = world().db;
    const { link, NOT_FOUND } = await fns();
    const cases = [
      // wrong org: another franchise's location
      { locationId: STRANGER, inviteId: INV_OTHER },
      // non-child location passed with this franchise's invite
      { locationId: STRANGER, inviteId: INV },
      // its own org is not its own location
      { locationId: PARENT, inviteId: INV },
      // invite that belongs to another location
      { locationId: CHILD, inviteId: INV_OTHER },
      // non-pending invite
      { locationId: CHILD, inviteId: INV_ACCEPTED },
      // expired: no link to copy
      { locationId: CHILD, inviteId: INV_EXPIRED },
      // missing
      { locationId: CHILD, inviteId: "99999999-9999-4999-8999-999999999999" },
    ];
    for (const data of cases) {
      await expect(link({ data })).rejects.toThrow(NOT_FOUND);
    }
  });

  it("a different franchise cannot read this franchise's link", async () => {
    state.callerOrg = OTHER_PARENT;
    state.db = world().db;
    const { link, NOT_FOUND } = await fns();
    await expect(link({ data: { locationId: CHILD, inviteId: INV } })).rejects.toThrow(NOT_FOUND);
  });
});

describe("resendFranchiseLocationInvite", () => {
  it("renews and resends one invitation, audits it, and returns no token", async () => {
    const w = world();
    state.db = w.db;
    const { resend } = await fns();
    const r = await resend({ data: { locationId: CHILD, inviteId: INV } });
    expect(r.emailSent).toBe(true);
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual(["owner@north.test"]);
    expect(sent[0].text).toContain(`/invite/${TOKEN}`);
    expect(w.writes.updates).toEqual([{ expires_at: r.expiresAt, id: INV }]);
    const audit = w.writes.inserts.find((x) => x.table === "platform_admin_audit");
    expect(audit?.row).toMatchObject({
      actor_user_id: "parent-owner",
      organization_id: CHILD,
      action: "resend_invite",
    });
    expect(JSON.stringify(audit)).not.toContain(TOKEN);
  });

  it("renews an expired pending invitation", async () => {
    const w = world();
    state.db = w.db;
    const { resend } = await fns();
    const r = await resend({ data: { locationId: CHILD, inviteId: INV_EXPIRED } });
    expect(new Date(r.expiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  it("refuses wrong org, non-child location and non-pending invites, and sends nothing", async () => {
    const w = world();
    state.db = w.db;
    const { resend, NOT_FOUND } = await fns();
    for (const data of [
      { locationId: STRANGER, inviteId: INV_OTHER },
      { locationId: STRANGER, inviteId: INV },
      { locationId: CHILD, inviteId: INV_OTHER },
      { locationId: CHILD, inviteId: INV_ACCEPTED },
    ]) {
      await expect(resend({ data })).rejects.toThrow(NOT_FOUND);
    }
    expect(sent).toHaveLength(0);
    expect(w.writes.updates).toHaveLength(0);
    expect(w.writes.inserts).toHaveLength(0);
  });

  it("rejects ids that are not uuids before touching anything", async () => {
    const w = world();
    state.db = w.db;
    const { resend } = await fns();
    await expect(resend({ data: { locationId: "x", inviteId: INV } })).rejects.toThrow();
    expect(state.gate).toEqual([]);
  });
});

describe("only the invitations the franchise sent (#1106 review)", () => {
  it("leaves out a staff invite the location's own owner made, and one with no sender", async () => {
    state.db = world().db;
    const { list } = await fns();
    const { invites } = await list();
    const ids = invites.map((i: any) => i.id);
    expect(ids).not.toContain(INV_STAFF);
    expect(ids).not.toContain(INV_NULL);
    const json = JSON.stringify(invites);
    expect(json).not.toContain(STAFF_TOKEN);
    expect(json).not.toContain("tech@north.test");
  });

  it("get-link refuses the child's own staff invite and a null sender, as not found", async () => {
    state.db = world().db;
    const { link, NOT_FOUND } = await fns();
    await expect(link({ data: { locationId: CHILD, inviteId: INV_STAFF } })).rejects.toThrow(
      NOT_FOUND,
    );
    await expect(link({ data: { locationId: CHILD, inviteId: INV_NULL } })).rejects.toThrow(
      NOT_FOUND,
    );
  });

  it("resend refuses them too, and sends or writes nothing", async () => {
    const w = world();
    state.db = w.db;
    const { resend, NOT_FOUND } = await fns();
    for (const inviteId of [INV_STAFF, INV_NULL]) {
      await expect(resend({ data: { locationId: CHILD, inviteId } })).rejects.toThrow(NOT_FOUND);
    }
    expect(sent).toHaveLength(0);
    expect(w.writes.updates).toHaveLength(0);
    expect(w.writes.inserts).toHaveLength(0);
  });

  it("an invite at this location sent by another franchise's member is refused", async () => {
    const w = world();
    w.tables.org_invites.push({
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      organization_id: CHILD,
      email: "odd@north.test",
      role: "tech",
      status: "pending",
      invited_by: OTHER_OWNER,
      token: "e".repeat(48),
      created_at: OPENED,
      expires_at: future(),
    });
    state.db = w.db;
    const { list, link, NOT_FOUND } = await fns();
    const { invites } = await list();
    expect(invites.map((i: any) => i.email)).not.toContain("odd@north.test");
    await expect(
      link({ data: { locationId: CHILD, inviteId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" } }),
    ).rejects.toThrow(NOT_FOUND);
  });
});

describe("only invitations written when the franchise opened the location (#1106 Rigel)", () => {
  const MOVED = "moved-office-manager";
  const INV_MOVED = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const MOVED_TOKEN = "9".repeat(48);
  const MOVED_TO_PARENT = "2026-05-01T10:00:00+00:00";

  // An office manager at the location made a staff invite there, was turned
  // off at the location, then joined the parent: their only role is now there.
  function movedSender(createdAt: string) {
    const w = world();
    w.tables.user_roles.push({
      user_id: MOVED,
      organization_id: PARENT,
      role: "tech",
      created_at: MOVED_TO_PARENT,
    });
    w.tables.org_invites.push({
      id: INV_MOVED,
      organization_id: CHILD,
      email: "hire@north.test",
      role: "tech",
      status: "pending",
      invited_by: MOVED,
      token: MOVED_TOKEN,
      created_at: createdAt,
      expires_at: future(),
    });
    return w;
  }

  for (const [label, createdAt] of [
    ["made at the location later", LATER],
    // Even with created_at rewritten to the location's: they joined the parent after.
    ["created_at rewritten to the opening", OPENED],
  ] as const) {
    it(`a sender who moved to the parent does not bring the location's invite (${label})`, async () => {
      const w = movedSender(createdAt);
      state.db = w.db;
      const { list, link, resend, NOT_FOUND } = await fns();
      const { invites } = await list();
      expect(invites.map((i: any) => i.id)).not.toContain(INV_MOVED);
      const json = JSON.stringify(invites);
      expect(json).not.toContain("hire@north.test");
      expect(json).not.toContain(MOVED_TOKEN);
      await expect(link({ data: { locationId: CHILD, inviteId: INV_MOVED } })).rejects.toThrow(
        NOT_FOUND,
      );
      await expect(resend({ data: { locationId: CHILD, inviteId: INV_MOVED } })).rejects.toThrow(
        NOT_FOUND,
      );
      expect(sent).toHaveLength(0);
      expect(w.writes.updates).toHaveLength(0);
      expect(w.writes.inserts).toHaveLength(0);
    });
  }

  it("a parent owner's invite made after the opening, in another transaction, is left out", async () => {
    const w = world();
    w.tables.org_invites.find((r) => r.id === INV)!.created_at = LATER;
    state.db = w.db;
    const { list, link, resend, NOT_FOUND } = await fns();
    expect((await list()).invites.map((i: any) => i.id)).not.toContain(INV);
    await expect(link({ data: { locationId: CHILD, inviteId: INV } })).rejects.toThrow(NOT_FOUND);
    await expect(resend({ data: { locationId: CHILD, inviteId: INV } })).rejects.toThrow(NOT_FOUND);
    expect(sent).toHaveLength(0);
  });

  it("a deleted location is left out of the list and refused", async () => {
    const w = world();
    w.tables.organizations.find((o) => o.id === CHILD)!.deleted_at = LATER;
    state.db = w.db;
    const { list, link, resend, NOT_FOUND } = await fns();
    expect((await list()).invites).toEqual([]);
    await expect(link({ data: { locationId: CHILD, inviteId: INV } })).rejects.toThrow(NOT_FOUND);
    await expect(resend({ data: { locationId: CHILD, inviteId: INV } })).rejects.toThrow(NOT_FOUND);
    expect(sent).toHaveLength(0);
  });
});

describe("the demo rule on resend (#1106 Rigel, low)", () => {
  for (const demoOrg of [CHILD, PARENT]) {
    it(`a demo ${demoOrg === CHILD ? "location" : "franchise"} resends only to @demo.test`, async () => {
      const w = world();
      w.tables.organizations.find((o) => o.id === demoOrg)!.slug = "demo";
      state.db = w.db;
      const { resend } = await fns();
      await expect(resend({ data: { locationId: CHILD, inviteId: INV } })).rejects.toThrow(
        "Demo organization invites must use an @demo.test address",
      );
      expect(sent).toHaveLength(0);
      expect(w.writes.updates).toHaveLength(0);
      expect(w.writes.inserts).toHaveLength(0);

      w.tables.org_invites.find((r) => r.id === INV)!.email = "owner@demo.test";
      const r = await resend({ data: { locationId: CHILD, inviteId: INV } });
      expect(r.emailSent).toBe(true);
      expect(sent[0].to).toEqual(["owner@demo.test"]);
    });
  }
});
