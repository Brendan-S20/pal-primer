// A franchise-location invite carries its link.
//
// provision_franchise_location writes each invitation, with its token, in SQL.
// The email that tells the invitee used to link to a bare /auth, and
// registerAccount refuses a new account for an invited address without that
// invitation's token (#1103), so a new location's owner had no way in. The
// email now carries /invite/<token>, the screen offers the same link to copy
// when the email did not go out, and that token registers the invitee.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ProvisionedInvite } from "@/lib/franchise-provision.functions";

const ROOT = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

type CallServerFn = (args: { data: unknown }) => Promise<{ invited: ProvisionedInvite[] }>;

const TOKEN = "a1b2c3d4e5f60718293a4b5c6d7e8f9001122334455667788";
const OWNER = "owner@north.test";

const state = vi.hoisted(() => ({
  adminDb: null as unknown,
  rpc: null as unknown,
}));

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
          fn({
            data: validate(args?.data),
            context: { userId: "parent-owner", supabase: { rpc: state.rpc } },
          }),
    };
    return builder;
  };
  return { createServerFn, createServerOnlyFn: (fn: unknown) => fn };
});
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/authz.server", () => ({
  requirePermission: async () => ({ orgId: "parent-org", role: "owner" }),
}));
vi.mock("@/lib/entitlements.server", () => ({ requireEntitlement: async () => undefined }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return state.adminDb;
  },
}));

type Rows = { data: unknown[] | null; error: { message: string } | null };

/** An admin client whose org_invites holds the rows the SQL just wrote. */
function admin(invites: Rows) {
  const seen = { eq: [] as Array<[string, unknown]>, created: [] as unknown[] };
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "ilike", "gt", "is"]) chain[m] = () => chain;
  chain.eq = (col: string, v: unknown) => (seen.eq.push([col, v]), chain);
  chain.then = (resolve: (r: Rows) => unknown) => resolve(invites);
  const db = {
    from: () => chain,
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

let sent: Array<{ to: string[]; html: string; text: string }> = [];

beforeEach(() => {
  sent = [];
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body));
      return new Response("{}", { status: 200 });
    }),
  );
  state.rpc = async (fn: string) => {
    expect(fn).toBe("provision_franchise_location");
    return { data: "new-location-org", error: null };
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function provision() {
  const { provisionFranchiseLocation } = await import("@/lib/franchise-provision.functions");
  return (provisionFranchiseLocation as unknown as CallServerFn)({
    data: { name: "North Austin", members: [{ email: OWNER, role: "owner" }] },
  });
}

describe("provisionFranchiseLocation", () => {
  it("emails each invitee their own invitation's link, with its token", async () => {
    const a = admin({ data: [{ email: OWNER, token: TOKEN }], error: null });
    state.adminDb = a.db;
    const r = await provision();
    // It reads only the location it just made, and only open invitations.
    expect(a.seen.eq).toContainEqual(["organization_id", "new-location-org"]);
    expect(a.seen.eq).toContainEqual(["status", "pending"]);

    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual([OWNER]);
    expect(sent[0].html).toContain(`/invite/${TOKEN}`);
    expect(sent[0].text).toContain(`/invite/${TOKEN}`);
    expect(sent[0].html).not.toMatch(/href="[^"]*\/auth"/);

    expect(r.invited).toEqual([
      {
        email: OWNER,
        role: "owner",
        emailed: true,
        link: expect.stringContaining(`/invite/${TOKEN}`),
      },
    ]);
  });

  it("returns the link when the email does not go out, so the owner can send it", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    state.adminDb = admin({ data: [{ email: OWNER, token: TOKEN }], error: null }).db;
    const r = await provision();
    expect(sent).toHaveLength(0);
    expect(r.invited[0].emailed).toBe(false);
    expect(r.invited[0].link).toMatch(new RegExp(`/invite/${TOKEN}$`));
  });

  it("sends no tokenless email when the invitations cannot be read back", async () => {
    state.adminDb = admin({ data: null, error: { message: "timeout" } }).db;
    const r = await provision();
    expect(sent).toHaveLength(0);
    expect(r.invited).toEqual([{ email: OWNER, role: "owner", emailed: false, link: null }]);
  });

  it("the token in that email registers the invitee", async () => {
    state.adminDb = admin({ data: [{ email: OWNER, token: TOKEN }], error: null }).db;
    await provision();
    const token = sent[0].text.match(/\/invite\/([0-9a-f]+)/)?.[1];
    expect(token).toBe(TOKEN);

    const { registerAccount, INVITATION_LINK_NEEDED } = await import("@/lib/auth-entry.functions");
    const form = { email: OWNER, password: "Correct-Horse-Battery-9", displayName: "Dana Reyes" };
    const reg = admin({ data: [{ token: TOKEN }], error: null });
    state.adminDb = reg.db;
    // Without the link: refused, as #1103 intends.
    await expect((registerAccount as unknown as CallServerFn)({ data: form })).rejects.toThrow(
      INVITATION_LINK_NEEDED,
    );
    expect(reg.seen.created).toHaveLength(0);
    // With the token from the email: the account is made.
    await expect(
      (registerAccount as unknown as CallServerFn)({ data: { ...form, inviteToken: token } }),
    ).resolves.toEqual({ ok: true });
    expect(reg.seen.created).toHaveLength(1);
  });
});

describe("the provisioning screen", () => {
  const src = read("src/components/ProvisionLocation.tsx");

  it("offers each invitation's link to copy", () => {
    expect(src).toMatch(/onClick=\{\(\) => copyLink\(i\.link!\)\}/);
    expect(src).toContain("Copy link");
  });

  it("no longer says signing up with the address is enough", () => {
    expect(src).not.toMatch(/sign up at the HoundStack app with\s+that exact address/);
    expect(src).not.toMatch(/set their own password when they sign up/);
  });
});
