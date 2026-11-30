// Nobody has a password until they have opened the inbox.
//
// registerAccount used to create accounts already confirmed, so signing up
// proved nothing about who holds the address. Then it kept the password typed
// at signup, which a newer confirmation email, asked for by somebody else,
// could make live. It now takes no password: it starts an unconfirmed account
// and emails a link to set one, and gives the same answer for every address.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const codeOnly = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

vi.mock("@tanstack/react-start", () => {
  const createServerFn = () => {
    let validate: (d: unknown) => unknown = (d) => d;
    const builder: any = {
      middleware: () => builder,
      inputValidator: (fn: typeof validate) => {
        validate = fn;
        return builder;
      },
      handler: (fn: any) =>
        Object.assign(
          async (args?: { data: unknown }) => fn({ data: validate(args?.data), context: {} }),
          { validate },
        ),
    };
    return builder;
  };
  return { createServerFn, createServerOnlyFn: (fn: unknown) => fn };
});
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));

const {
  SIGNUP_EMAIL_LIMITED,
  SIGNUP_FAILED,
  SIGNUP_LINK_QUIET_MS,
  checkEmailAccount,
  registerAccount,
  signUpUnconfirmed,
} = await import("@/lib/auth-entry.functions");
const { SIGNUP_LINK_SENT_AT, SIGNUP_ORG_PENDING } = await import("@/lib/signup-marker");
const { LOOKUP_TIMEOUT_MS, findAccountByEmail } = await import("@/lib/signup-account.server");
const { AccountLookupError } = await import("@/lib/error-tag");

const FORM = { email: "new@example.com", orgName: "Bark Patrol", displayName: "Jo" };
/** What an account made from FORM keeps. */
const KEPT = { org_name: "Bark Patrol", display_name: "Jo", phone: null, sms_consent: null };
const NONE = { org_name: null, display_name: null, phone: null, sms_consent: null };
const CREATED = "2026-11-30T12:00:00.000Z";
const NOW = Date.parse("2026-11-30T12:00:05.000Z");
const sentAgo = (ms: number) => ({ [SIGNUP_LINK_SENT_AT]: new Date(NOW - ms).toISOString() });

function clients(
  opts: {
    createError?: unknown;
    updateError?: unknown;
    deleteError?: unknown;
    resetError?: unknown;
  } = {},
) {
  const auth = {
    auth: {
      signUp: vi.fn(),
      resetPasswordForEmail: vi.fn(async (_e: string, _o: any) => ({
        error: opts.resetError ?? null,
      })),
    },
  };
  const admin = {
    auth: {
      admin: {
        createUser: vi.fn(async (_a: any) => ({
          data: { user: opts.createError ? null : { id: "u-1" } },
          error: opts.createError ?? null,
        })),
        updateUserById: vi.fn(async (_id: string, _a: any) => ({
          error: opts.updateError ?? null,
        })),
        deleteUser: vi.fn(async (_id: string) => ({ error: opts.deleteError ?? null })),
      },
    },
  };
  return { auth, admin };
}

const run = (
  c: ReturnType<typeof clients>,
  over: Record<string, unknown> = {},
  findAccount: (email: string) => Promise<any> = async () => null,
) => signUpUnconfirmed(c.auth, c.admin, { ...FORM, ...over }, { findAccount, now: () => NOW });

const waiting =
  (app_metadata: Record<string, unknown> = {}, user_metadata: Record<string, unknown> = KEPT) =>
  async () => ({
    id: "u-1",
    email: FORM.email,
    email_confirmed_at: null,
    app_metadata,
    user_metadata,
  });

const logged = () => JSON.stringify(vi.mocked(console.error).mock.calls);

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("a new address", () => {
  it("starts an unconfirmed account with no password, and sends only a set-password link", async () => {
    const c = clients();
    await run(c);
    expect(c.admin.auth.admin.createUser).toHaveBeenCalledWith({
      email: FORM.email,
      email_confirm: false,
      user_metadata: KEPT,
      app_metadata: { [SIGNUP_ORG_PENDING]: true, ...sentAgo(0) },
    });
    expect(c.auth.auth.signUp).not.toHaveBeenCalled();
    expect(c.admin.auth.admin.updateUserById).not.toHaveBeenCalled();
    expect(c.auth.auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
    expect(c.auth.auth.resetPasswordForEmail.mock.calls[0][1].redirectTo).toMatch(
      /^https:\/\/[^?]+\/reset-password$/,
    );
  });

  it("does not mark an invited teammate, who joins rather than builds", async () => {
    const c = clients();
    await run(c, { orgName: undefined });
    expect(c.admin.auth.admin.createUser.mock.calls[0][0].app_metadata).toEqual(sentAgo(0));
  });

  it("an old tab's password and invitation token are dropped at the door", () => {
    const { validate } = registerAccount as unknown as { validate: (d: unknown) => unknown };
    expect(
      validate({ ...FORM, password: "Correct-Horse-Battery-9", inviteToken: "tok-1234567890" }),
    ).toEqual(FORM);
  });

  it.each([
    ["an email limit", { message: "email rate limit exceeded", status: 429 }, SIGNUP_EMAIL_LIMITED],
    ["a refused send", { message: "smtp down for new@example.com", status: 500 }, SIGNUP_FAILED],
  ])(
    "after %s, removes the account it made, so nothing is left behind",
    async (_l, resetError, said) => {
      const c = clients({ resetError });
      await expect(run(c)).rejects.toThrow(said);
      expect(c.admin.auth.admin.deleteUser).toHaveBeenCalledWith("u-1");
      expect(logged()).not.toContain("new@");
      expect(logged()).not.toContain("example.com");
    },
  );

  it("if it cannot be removed, the next try can still send a link", async () => {
    const c = clients({ resetError: { status: 500 }, deleteError: { status: 500 } });
    await expect(run(c)).rejects.toThrow(SIGNUP_FAILED);
    expect(c.admin.auth.admin.updateUserById).toHaveBeenCalledWith("u-1", {
      app_metadata: { [SIGNUP_LINK_SENT_AT]: null },
    });
  });

  it("keeps the account when the auth server says a link has just gone", async () => {
    const c = clients({
      resetError: { message: "For security purposes, you can only request this after 55 seconds." },
    });
    await expect(run(c)).resolves.toBeUndefined();
    expect(c.admin.auth.admin.deleteUser).not.toHaveBeenCalled();
  });

  it("two signups creating one address at once: the loser treats it as waiting", async () => {
    const c = clients({ createError: { code: "email_exists", status: 422 } });
    const findAccount = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockImplementation(waiting(sentAgo(0)));
    await expect(run(c, {}, findAccount)).resolves.toBeUndefined();
    expect(c.admin.auth.admin.deleteUser).not.toHaveBeenCalled();
    expect(c.auth.auth.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("an account that could not be made is a failure, logged without the address", async () => {
    const c = clients({
      createError: { message: "Database error for new@example.com", status: 500 },
    });
    await expect(run(c)).rejects.toThrow(SIGNUP_FAILED);
    expect(c.auth.auth.resetPasswordForEmail).not.toHaveBeenCalled();
    expect(logged()).toContain("500");
    expect(logged()).not.toContain("new@");
  });

  it("does not create anything when it cannot tell whether the address is taken", async () => {
    for (const thrown of [
      new AccountLookupError("account lookup timed out"),
      new Error("connect failed for new@example.com"),
    ]) {
      const c = clients();
      const findAccount = async () => {
        throw thrown;
      };
      await expect(run(c, {}, findAccount)).rejects.toThrow(SIGNUP_FAILED);
      expect(c.admin.auth.admin.createUser).not.toHaveBeenCalled();
    }
    expect(logged()).toContain("account lookup timed out");
    expect(logged()).not.toContain("new@");
  });
});

describe("an address still waiting for its owner", () => {
  it("never sets or changes a password, and never confirms", async () => {
    const c = clients();
    await run(c, { displayName: "Somebody Else" }, waiting());
    for (const [, change] of c.admin.auth.admin.updateUserById.mock.calls) {
      expect(change).not.toHaveProperty("password");
      expect(change).not.toHaveProperty("email_confirm");
    }
    expect(c.admin.auth.admin.createUser).not.toHaveBeenCalled();
    expect(c.auth.auth.signUp).not.toHaveBeenCalled();
  });

  it("two signups that typed different things: neither's details are kept", async () => {
    const c = clients();
    await run(c, { orgName: "Another Business" }, waiting({ [SIGNUP_ORG_PENDING]: true }));
    expect(c.admin.auth.admin.updateUserById).toHaveBeenCalledWith("u-1", {
      user_metadata: NONE,
      app_metadata: { [SIGNUP_ORG_PENDING]: null, ...sentAgo(0) },
    });
    expect(c.auth.auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
  });

  it("the same person pressing again keeps their details, and gets a new link", async () => {
    const c = clients();
    await run(c, {}, waiting(sentAgo(SIGNUP_LINK_QUIET_MS)));
    expect(c.admin.auth.admin.updateUserById).toHaveBeenCalledWith("u-1", {
      app_metadata: sentAgo(0),
    });
    expect(c.auth.auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
  });

  it.each([0, 5_000, 61_000, SIGNUP_LINK_QUIET_MS - 1])(
    "%i ms after the link went, the same signup changes nothing and sends nothing",
    async (ago) => {
      const c = clients();
      await expect(run(c, {}, waiting(sentAgo(ago)))).resolves.toBeUndefined();
      expect(c.admin.auth.admin.updateUserById).not.toHaveBeenCalled();
      expect(c.auth.auth.resetPasswordForEmail).not.toHaveBeenCalled();
    },
  );

  it("inside the quiet period, different details are still dropped, with no new email", async () => {
    const c = clients();
    await run(c, { displayName: "Somebody Else" }, waiting(sentAgo(5_000)));
    expect(c.admin.auth.admin.updateUserById).toHaveBeenCalledWith("u-1", {
      user_metadata: NONE,
      app_metadata: { [SIGNUP_ORG_PENDING]: null },
    });
    expect(c.auth.auth.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("details already dropped stay dropped", async () => {
    const c = clients();
    await run(c, {}, waiting(sentAgo(5_000), NONE));
    expect(c.admin.auth.admin.updateUserById).not.toHaveBeenCalled();
  });

  it("repeats arriving together send one email", async () => {
    const c = clients();
    await Promise.all([1, 2, 3, 4].map(() => run(c, {}, waiting())));
    expect(c.admin.auth.admin.updateUserById).toHaveBeenCalledTimes(1);
    expect(c.auth.auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
  });

  it("does not report success when the account could not be updated", async () => {
    const c = clients({ updateError: { status: 500 } });
    await expect(run(c, {}, waiting())).rejects.toThrow(SIGNUP_FAILED);
    expect(c.auth.auth.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("a link that did not go is not success, can be retried, and removes nothing", async () => {
    const c = clients({ resetError: { message: "smtp down", status: 500 } });
    await expect(run(c, {}, waiting())).rejects.toThrow(SIGNUP_FAILED);
    expect(c.admin.auth.admin.updateUserById).toHaveBeenLastCalledWith("u-1", {
      app_metadata: { [SIGNUP_LINK_SENT_AT]: null },
    });
    expect(c.admin.auth.admin.deleteUser).not.toHaveBeenCalled();
  });
});

describe("looking an address up", () => {
  const page = (users: unknown[]) => new Response(JSON.stringify({ users }), { status: 200 });
  beforeEach(() => {
    vi.stubEnv("SERVICE_ROLE_KEY", "sb_secret_test");
  });

  it("counts only the exact address, and reads on past addresses that contain it", async () => {
    const others = Array.from({ length: 200 }, (_, i) => ({
      id: `x${i}`,
      email: `x${i}new@example.com`,
    }));
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(page(others))
      .mockResolvedValueOnce(page([{ id: "u-1", email: "new@example.com" }]));
    await expect(findAccountByEmail("New@Example.com", fetchImpl)).resolves.toMatchObject({
      id: "u-1",
    });
    expect(String(fetchImpl.mock.calls[1][0])).toContain("page=2");
    // A new-style secret key is not a bearer token.
    expect(fetchImpl.mock.calls[0][1].headers).toEqual({ apikey: "sb_secret_test" });
  });

  it("is null only when the list ends without it", async () => {
    const fetchImpl = vi.fn(async () => page([{ id: "x", email: "xnew@example.com" }]));
    await expect(findAccountByEmail("new@example.com", fetchImpl)).resolves.toBeNull();
  });

  it("throws, without the address, when it cannot tell", async () => {
    const fetchImpl = vi.fn(async () => new Response("no", { status: 500 }));
    const error = await findAccountByEmail("new@example.com", fetchImpl).catch((e) => e);
    expect(error.message).toBe("account lookup answered 500");
  });

  it("keeps the address out of what it throws, whatever the failure quoted", async () => {
    const quoting = [
      vi.fn(async () => {
        throw new Error("fetch https://auth/admin/users?filter=new%40example.com failed");
      }),
      vi.fn(async () => new Response("new@example.com is not json", { status: 200 })),
      vi.fn(async () => new Response(JSON.stringify({ msg: "new@example.com" }), { status: 200 })),
    ];
    for (const fetchImpl of quoting) {
      const error = await findAccountByEmail("new@example.com", fetchImpl).catch((e) => e);
      expect(error).toBeInstanceOf(AccountLookupError);
      expect(error.message).toMatch(/^account lookup /);
      expect(`${error.message} ${error.stack} ${String(error.cause)}`).not.toMatch(
        /new(@|%40)|example\.com is/,
      );
    }
  });

  it("gives up on a server that never answers", async () => {
    const fetchImpl = vi.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_ok, fail) => {
          init!.signal!.addEventListener("abort", () => fail(init!.signal!.reason));
        }),
    );
    const error = await findAccountByEmail("new@example.com", fetchImpl as never, 20).catch(
      (e) => e,
    );
    expect(error.message).toBe("account lookup timed out");
  });

  it("one time limit covers every page and its body", async () => {
    const full = Array.from({ length: 200 }, (_, i) => ({ id: `x${i}`, email: `x${i}@a.test` }));
    const signals: unknown[] = [];
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      signals.push(init!.signal);
      return signals.length === 1
        ? page(full)
        : ({
            ok: true,
            status: 200,
            json: () =>
              new Promise((_ok, fail) => {
                init!.signal!.addEventListener("abort", () => fail(init!.signal!.reason));
              }),
          } as unknown as Response);
    });
    const error = await findAccountByEmail("new@example.com", fetchImpl as never, 20).catch(
      (e) => e,
    );
    expect(error.message).toBe("account lookup timed out");
    expect(signals[1]).toBe(signals[0]);
    expect(LOOKUP_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
  });
});

describe("every address gets the same answer", () => {
  it("a confirmed account is left alone and sent nothing", async () => {
    const c = clients();
    const findAccount = async () => ({ id: "u-9", email_confirmed_at: CREATED });
    await expect(run(c, {}, findAccount)).resolves.toBeUndefined();
    expect(c.admin.auth.admin.createUser).not.toHaveBeenCalled();
    expect(c.admin.auth.admin.updateUserById).not.toHaveBeenCalled();
    expect(c.auth.auth.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("the old address check says the same thing for any address and looks nothing up", async () => {
    const call = checkEmailAccount as unknown as (a: { data: unknown }) => Promise<unknown>;
    for (const email of ["owner@example.com", "nobody@example.com"]) {
      await expect(call({ data: { email } })).resolves.toEqual({
        exists: true,
        pendingInvite: false,
      });
    }
  });
});

describe("the code", () => {
  const server = codeOnly(read("src/lib/auth-entry.functions.ts"));
  const started = codeOnly(read("src/routes/get-started.tsx"));
  const auth = codeOnly(read("src/routes/auth.tsx"));

  it("nothing in the signup path confirms an account or gives it a password", () => {
    expect(server).not.toMatch(/email_confirm\s*:\s*true/);
    expect(server).not.toMatch(/\.signUp\(/);
    const flow = server.slice(server.indexOf("export async function signUpUnconfirmed"));
    expect(flow).not.toMatch(/password\s*:/);
    expect(server).toMatch(/SUPABASE_PUBLISHABLE_KEY/);
  });

  it("the pages ask the person to check their email, and look no address up", () => {
    expect(started).toMatch(/<CheckYourEmail/);
    expect(started).not.toMatch(/checkEmailAccount|checkNewPassword/);
    expect(auth).not.toMatch(/checkEmailAccount|checkFn/);
  });

  it("Get started asks for no password, sends no invitation token, never signs in", () => {
    expect(started).not.toMatch(/type="password"|PasswordField/);
    expect(started).not.toMatch(/inviteToken:\s*(token\b|pendingInviteToken)/);
    expect(started).not.toMatch(/signInWithPassword/);
  });

  it("the password step still has Forgot password? beside the field", () => {
    expect(read("src/routes/auth.tsx")).toMatch(
      /void forgotPassword\(\)[\s\S]{0,600}Forgot password\?/,
    );
  });

  it("a failed reset says so in words, never silently", () => {
    const fp = auth.slice(auth.indexOf("const forgotPassword"));
    expect(fp.slice(0, 700)).toMatch(/if \(!r\.ok\) setError\(r\.message\);/);
  });
});
