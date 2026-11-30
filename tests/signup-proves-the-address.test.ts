// Only the inbox can confirm a new account.
//
// registerAccount used to create accounts already confirmed, so signing up
// proved nothing about who holds the address. It now asks the auth server for
// an unconfirmed account with the public key, and gives the same answer for
// every address.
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
      handler: (fn: any) => async (args?: { data: unknown }) =>
        fn({ data: validate(args?.data), context: {} }),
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
  signUpUnconfirmed,
} = await import("@/lib/auth-entry.functions");
const { SIGNUP_LINK_SENT_AT, SIGNUP_ORG_PENDING } = await import("@/lib/signup-marker");
const { findAccountByEmail } = await import("@/lib/signup-account.server");

const FORM = {
  email: "new@example.com",
  password: "Correct-Horse-Battery-9",
  orgName: "Bark Patrol",
  displayName: "Jo",
};

const CREATED = "2026-11-30T12:00:00.000Z";
const user = (over: Record<string, unknown> = {}) => ({
  id: "u-1",
  identities: [{ id: "i-1" }],
  email_confirmed_at: null,
  created_at: CREATED,
  confirmation_sent_at: "2026-11-30T12:00:00.050Z",
  ...over,
});
/** The account was already waiting when this request arrived. */
const WAITING = user({ confirmation_sent_at: "2026-11-30T12:00:02.500Z" });

function clients(
  answer: { user?: unknown; error?: unknown } = {},
  opts: { updateError?: unknown; resetError?: unknown } = {},
) {
  const auth = {
    auth: {
      signUp: vi.fn(async (_a: any) => ({
        data: { user: answer.user ?? null },
        error: answer.error ?? null,
      })),
      resetPasswordForEmail: vi.fn(async (_e: string, _o: any) => ({
        error: opts.resetError ?? null,
      })),
    },
  };
  const admin = {
    auth: {
      admin: {
        createUser: vi.fn(),
        updateUserById: vi.fn(async (_id: string, _a: any) => ({
          error: opts.updateError ?? null,
        })),
      },
    },
  };
  return { auth, admin };
}

const NOW = Date.parse("2026-11-30T12:00:05.000Z");
const run = (
  c: ReturnType<typeof clients>,
  over: Record<string, unknown> = {},
  checks: Record<string, unknown> = {},
) =>
  signUpUnconfirmed(
    c.auth,
    c.admin,
    { ...FORM, ...over },
    { findAccount: async () => null, isBreached: async () => false, now: () => NOW, ...checks },
  );

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("a new address", () => {
  it("asks the auth server for an unconfirmed account; the service role never creates one", async () => {
    const c = clients({ user: user() });
    await run(c);
    expect(c.auth.auth.signUp).toHaveBeenCalledTimes(1);
    expect(c.admin.auth.admin.createUser).not.toHaveBeenCalled();
    const sent = c.auth.auth.signUp.mock.calls[0][0];
    expect(sent).not.toHaveProperty("email_confirm");
    expect(sent.options.data).not.toHaveProperty(SIGNUP_ORG_PENDING);
  });

  it("marks a signup that named a business as unfinished, server-side (#765)", async () => {
    const c = clients({ user: user() });
    await run(c);
    expect(c.admin.auth.admin.updateUserById).toHaveBeenCalledWith("u-1", {
      app_metadata: { [SIGNUP_ORG_PENDING]: true },
    });
    expect(c.auth.auth.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("does not mark an invited teammate, who joins rather than builds", async () => {
    const c = clients({ user: user() });
    await run(c, { orgName: undefined });
    expect(c.admin.auth.admin.updateUserById).toHaveBeenCalledWith("u-1", {
      app_metadata: { [SIGNUP_ORG_PENDING]: null },
    });
  });

  it("carries an invitation back in the confirmation link, and only there", async () => {
    const c = clients({ user: user() });
    await run(c, { inviteToken: "tok-another-business-1234" });
    expect(c.auth.auth.signUp.mock.calls[0][0].options.emailRedirectTo).toMatch(
      /\/auth\?invite=tok-another-business-1234$/,
    );
    // A token changes nothing about the account: still unconfirmed.
    expect(JSON.stringify(c.admin.auth.admin.updateUserById.mock.calls)).not.toMatch(/confirm/);
  });
});

describe("an address with two claims on it", () => {
  const found =
    (app_metadata: Record<string, unknown> = {}) =>
    async () => ({
      id: "u-1",
      email: FORM.email,
      email_confirmed_at: null,
      app_metadata,
    });
  const sentAgo = (ms: number) => ({ [SIGNUP_LINK_SENT_AT]: new Date(NOW - ms).toISOString() });

  it.each([
    ["found before asking", { answer: {}, checks: { findAccount: found() } }],
    ["appearing while this signup ran", { answer: { user: WAITING }, checks: {} }],
  ])(
    "%s: keeps neither password nor the typed details, and sends a set-password link",
    async (_label, { answer, checks }) => {
      const c = clients(answer);
      await run(c, {}, checks);
      const [, change] = c.admin.auth.admin.updateUserById.mock.calls[0];
      expect(change.password).not.toBe(FORM.password);
      expect(change.password.length).toBeGreaterThan(40);
      expect(change.user_metadata).toEqual({
        org_name: null,
        display_name: null,
        phone: null,
        sms_consent: null,
      });
      expect(change.app_metadata).toEqual({
        [SIGNUP_ORG_PENDING]: null,
        [SIGNUP_LINK_SENT_AT]: new Date(NOW).toISOString(),
      });
      expect(change).not.toHaveProperty("email_confirm");
      expect(c.auth.auth.resetPasswordForEmail).toHaveBeenCalledWith(
        FORM.email,
        expect.objectContaining({ redirectTo: expect.stringMatching(/\/reset-password$/) }),
      );
    },
  );

  it("a waiting address is never signed up again, so no confirmation email goes", async () => {
    const c = clients();
    await run(c, { inviteToken: "tok-another-business-1234" }, { findAccount: found() });
    expect(c.auth.auth.signUp).not.toHaveBeenCalled();
    expect(JSON.stringify(c.auth.auth.resetPasswordForEmail.mock.calls)).not.toContain("tok-");
  });

  // An auth server that makes callers wait 60 s between emails refuses a
  // repeat 5 s later. The first caller's password and link must not survive.
  it("the wait-before-another-email answer still replaces the first password", async () => {
    const c = clients({
      error: { message: "For security purposes, you can only request this after 55 seconds." },
    });
    const findAccount = vi.fn().mockResolvedValueOnce(null).mockImplementation(found());
    await expect(run(c, {}, { findAccount })).resolves.toBeUndefined();
    expect(c.admin.auth.admin.updateUserById.mock.calls[0][1].password).toBeTruthy();
    expect(c.auth.auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
  });

  // Two signups creating one address at the same instant: the auth server
  // makes one account and answers the other with a server error.
  it("a server error that left an account waiting replaces its password too", async () => {
    const c = clients({ error: { message: "Database error saving new user", status: 500 } });
    const findAccount = vi.fn().mockResolvedValueOnce(null).mockImplementation(found());
    await expect(run(c, {}, { findAccount })).resolves.toBeUndefined();
    expect(c.admin.auth.admin.updateUserById.mock.calls[0][1].password).toBeTruthy();
    expect(c.auth.auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
  });

  it("repeats arriving together send one email", async () => {
    const c = clients();
    await Promise.all([1, 2, 3, 4].map(() => run(c, {}, { findAccount: found() })));
    expect(c.admin.auth.admin.updateUserById).toHaveBeenCalledTimes(1);
    expect(c.auth.auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
  });

  it.each([0, 5_000, 61_000, SIGNUP_LINK_QUIET_MS - 1])(
    "%i ms after the link went, another signup changes nothing and sends nothing",
    async (ago) => {
      const c = clients();
      await expect(run(c, {}, { findAccount: found(sentAgo(ago)) })).resolves.toBeUndefined();
      expect(c.auth.auth.signUp).not.toHaveBeenCalled();
      expect(c.admin.auth.admin.updateUserById).not.toHaveBeenCalled();
      expect(c.auth.auth.resetPasswordForEmail).not.toHaveBeenCalled();
    },
  );

  it("sends a new link once the quiet period is over", async () => {
    const c = clients();
    await run(c, {}, { findAccount: found(sentAgo(SIGNUP_LINK_QUIET_MS)) });
    expect(c.auth.auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
  });

  it("does not report success when the older password could not be replaced", async () => {
    const c = clients({}, { updateError: { status: 500 } });
    await expect(run(c, {}, { findAccount: found() })).rejects.toThrow(SIGNUP_FAILED);
    expect(c.auth.auth.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("a set-password email that did not go is not success, and can be retried", async () => {
    const c = clients({}, { resetError: { message: "smtp down", status: 500 } });
    await expect(run(c, {}, { findAccount: found() })).rejects.toThrow(SIGNUP_FAILED);
    expect(c.admin.auth.admin.updateUserById).toHaveBeenLastCalledWith("u-1", {
      app_metadata: { [SIGNUP_LINK_SENT_AT]: null },
    });
  });

  it("does not sign anything up when it cannot tell whether the address is waiting", async () => {
    const c = clients({ user: user() });
    const findAccount = async () => {
      throw new Error("account lookup answered 500");
    };
    await expect(run(c, {}, { findAccount })).rejects.toThrow(SIGNUP_FAILED);
    expect(c.auth.auth.signUp).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(FORM.email);
  });

  it("refuses a leaked password the same way, waiting address or not", async () => {
    for (const findAccount of [async () => null, found(), found(sentAgo(0))]) {
      const c = clients({ user: user() });
      await expect(run(c, {}, { findAccount, isBreached: async () => true })).rejects.toThrow();
      expect(c.auth.auth.signUp).not.toHaveBeenCalled();
      expect(c.admin.auth.admin.updateUserById).not.toHaveBeenCalled();
    }
  });

  it("a confirmed account is left alone", async () => {
    const c = clients({ user: user({ identities: [] }) });
    const findAccount = async () => ({ id: "u-9", email_confirmed_at: CREATED });
    await run(c, {}, { findAccount });
    expect(c.admin.auth.admin.updateUserById).not.toHaveBeenCalled();
    expect(c.auth.auth.resetPasswordForEmail).not.toHaveBeenCalled();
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
});

describe("every address gets the same answer", () => {
  it.each([
    ["a confirmed account (the auth server's stand-in)", { user: user({ identities: [] }) }],
    ["an older server saying it is registered", { error: { message: "User already registered" } }],
  ])("%s: returns quietly and changes nothing", async (_label, answer) => {
    const c = clients(answer);
    await expect(run(c)).resolves.toBeUndefined();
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

describe("failures", () => {
  it("names the email limit", async () => {
    const c = clients({ error: { message: "email rate limit exceeded", status: 429 } });
    await expect(run(c)).rejects.toThrow(SIGNUP_EMAIL_LIMITED);
  });

  it("never passes on the auth server's own text, or logs the address", async () => {
    const c = clients({ error: { message: "Database error for new@example.com", status: 500 } });
    await expect(run(c)).rejects.toThrow(SIGNUP_FAILED);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(FORM.email);
  });

  it("an auth server that confirmed by itself is logged, and nothing more is done", async () => {
    const c = clients({ user: user({ email_confirmed_at: CREATED }) });
    await expect(run(c)).resolves.toBeUndefined();
    expect(c.admin.auth.admin.updateUserById).not.toHaveBeenCalled();
  });
});

describe("the code", () => {
  const server = codeOnly(read("src/lib/auth-entry.functions.ts"));
  const started = codeOnly(read("src/routes/get-started.tsx"));
  const auth = codeOnly(read("src/routes/auth.tsx"));

  it("nothing in the signup path creates an account already confirmed", () => {
    expect(server).not.toMatch(/email_confirm\s*:/);
    expect(server).not.toMatch(/admin\.createUser/);
    expect(server).toMatch(/SUPABASE_PUBLISHABLE_KEY/);
  });

  it("the pages ask the person to check their email, and look no address up", () => {
    expect(started).toMatch(/<CheckYourEmail/);
    expect(started).not.toMatch(/checkEmailAccount/);
    expect(auth).not.toMatch(/checkEmailAccount|checkFn/);
  });

  it("Get started sends the invitation token it holds, and never signs in by itself", () => {
    const join = started.slice(started.indexOf("function JoinTeamPage"));
    expect(join).toMatch(/registerAccount\(\{\s*data: \{[^}]*inviteToken: token/);
    expect(started).toMatch(/inviteToken: pendingInviteToken\(\) \?\? undefined/);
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
