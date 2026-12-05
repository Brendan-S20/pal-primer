// #1109 item 1. The server half: does the address a teammate invitation was
// sent to still need an account? Token in, one boolean out. No address in, none
// out, and anything but a pending, unexpired invitation answers `false` (the
// sign-in path that exists today). Every database and auth call is a fake.

/* eslint-disable @typescript-eslint/no-explicit-any -- chainable fakes */
import { beforeEach, describe, expect, it, vi } from "vitest";

const DAY = 24 * 60 * 60 * 1000;
const TOKEN = "t".repeat(48);
type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  invites: [] as Row[],
  account: null as null | { id: string },
  lookupThrows: false,
  askedFor: [] as string[],
}));

vi.mock("@tanstack/react-start", () => {
  const createServerFn = () => {
    let validate: (d: unknown) => unknown = (d) => d;
    const b: any = {
      middleware: () => b,
      inputValidator: (fn: typeof validate) => {
        validate = fn;
        return b;
      },
      handler:
        (fn: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a?: { data: unknown }) =>
          fn({ data: validate(a?.data), context: {} }),
    };
    return b;
  };
  return { createServerFn, createServerOnlyFn: (fn: unknown) => fn };
});
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => {
      const filters: Row = {};
      const q: any = {
        select: () => q,
        eq: (k: string, v: unknown) => {
          filters[k] = v;
          return q;
        },
        maybeSingle: async () => ({
          data:
            state.invites.find((r) => Object.entries(filters).every(([k, v]) => r[k] === v)) ??
            null,
          error: null,
        }),
      };
      return q;
    },
  },
}));
vi.mock("@/lib/signup-account.server", () => ({
  findAccountByEmail: async (email: string) => {
    state.askedFor.push(email);
    if (state.lookupThrows) throw new Error("could not tell");
    return state.account;
  },
}));

const { inviteNeedsNewAccount } = await import("@/lib/platform-onboarding.functions");
const ask = (token: string = TOKEN) =>
  (inviteNeedsNewAccount as unknown as (a: { data: unknown }) => Promise<{ newAccount: boolean }>)({
    data: { token },
  });

beforeEach(() => {
  state.account = null;
  state.lookupThrows = false;
  state.askedFor = [];
  state.invites = [
    {
      token: TOKEN,
      email: "new@invited.test",
      status: "pending",
      expires_at: new Date(Date.now() + 5 * DAY).toISOString(),
    },
  ];
});

describe("inviteNeedsNewAccount", () => {
  it("is true for a pending invitation whose address has no account", async () => {
    expect(await ask()).toEqual({ newAccount: true });
    expect(state.askedFor).toEqual(["new@invited.test"]);
  });

  it("is false when the address already has an account", async () => {
    state.account = { id: "u1" };
    expect(await ask()).toEqual({ newAccount: false });
  });

  it("is false when the lookup cannot tell: today's sign-in path", async () => {
    state.lookupThrows = true;
    expect(await ask()).toEqual({ newAccount: false });
  });

  it.each(["accepted", "revoked"])(
    "is false for a %s invitation, without a lookup",
    async (status) => {
      state.invites[0].status = status;
      expect(await ask()).toEqual({ newAccount: false });
      expect(state.askedFor).toEqual([]);
    },
  );

  it("is false for an expired invitation, without a lookup", async () => {
    state.invites[0].expires_at = new Date(Date.now() - DAY).toISOString();
    expect(await ask()).toEqual({ newAccount: false });
    expect(state.askedFor).toEqual([]);
  });

  it("is false for an unknown token, without a lookup, and answers nothing else", async () => {
    const r = await ask("u".repeat(48));
    expect(r).toEqual({ newAccount: false });
    expect(state.askedFor).toEqual([]);
  });

  it("takes only a token: an address is not an input", async () => {
    await expect(
      (inviteNeedsNewAccount as any)({ data: { email: "someone@else.test" } }),
    ).rejects.toThrow();
    expect(state.askedFor).toEqual([]);
  });
});
