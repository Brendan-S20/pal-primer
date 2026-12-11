// /invite/:token: a failed invites read is not "Invite not found" (#1432).
// The server turned a read error into reason "not_found". It now throws, so
// the page shows its existing "Couldn't check this invite" card. A token that
// matches nothing is still "not_found".

/* eslint-disable @typescript-eslint/no-explicit-any -- chainable fakes of the Supabase and TanStack builders */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  failTable: null as null | string,
  rows: {} as Record<string, any>,
}));

const db = {
  from: (table: string) => {
    const q: any = {
      select: () => q,
      eq: () => q,
      maybeSingle: async () =>
        h.failTable === table
          ? { data: null, error: { code: "57014", message: "timeout on token abc" } }
          : { data: h.rows[table] ?? null, error: null },
    };
    return q;
  },
};

vi.mock("@tanstack/react-start", () => ({
  createServerOnlyFn: (fn: unknown) => fn,
  createServerFn: () => {
    let validate: (d: unknown) => unknown = (d) => d;
    const b: any = {
      middleware: () => b,
      inputValidator: (v: (d: unknown) => unknown) => ((validate = v), b),
      handler:
        (fn: (ctx: { data: unknown; context: unknown }) => unknown) =>
        async (opts: { data?: unknown } = {}) =>
          fn({ data: validate(opts.data), context: {} }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: db }));

const TOKEN = "t".repeat(48);
const lookup = async () => {
  const { lookupInviteByToken } = await import("@/lib/platform-onboarding.functions");
  return (lookupInviteByToken as any)({ data: { token: TOKEN } });
};

beforeEach(() => {
  h.failTable = null;
  h.rows = {};
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the invite lookup", () => {
  it("throws when the platform_invites read fails", async () => {
    h.failTable = "platform_invites";
    await expect(lookup()).rejects.toThrow();
  });

  it("throws when the org_invites read fails", async () => {
    h.failTable = "org_invites";
    await expect(lookup()).rejects.toThrow();
  });

  it("keeps the database's words out of the error", async () => {
    h.failTable = "org_invites";
    await expect(lookup()).rejects.not.toThrow(/abc|timeout/);
  });

  it("a token that matches nothing is still not_found", async () => {
    expect(await lookup()).toEqual({ ok: false, reason: "not_found" });
  });

  it("a real teammate invite still opens", async () => {
    h.rows.org_invites = {
      email: "pat@example.com",
      role: "tech",
      status: "pending",
      organization_id: "org-a",
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      organizations: { name: "Acme", service_lines: null },
    };
    expect(await lookup()).toMatchObject({ ok: true, email: "pat@example.com" });
  });
});
