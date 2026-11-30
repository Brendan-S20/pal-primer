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

const { SIGNUP_EMAIL_LIMITED, SIGNUP_FAILED, checkEmailAccount, signUpUnconfirmed } =
  await import("@/lib/auth-entry.functions");
const { SIGNUP_ORG_PENDING } = await import("@/lib/signup-marker");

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

const wait = vi.fn(async () => {});
const run = (c: ReturnType<typeof clients>, over: Record<string, unknown> = {}) =>
  signUpUnconfirmed(c.auth, c.admin, { ...FORM, ...over }, wait);

beforeEach(() => {
  wait.mockClear();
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
  it("keeps neither password nor the typed details, and sends the inbox a set-password link", async () => {
    const c = clients({ user: WAITING });
    await run(c);
    const [, change] = c.admin.auth.admin.updateUserById.mock.calls[0];
    expect(change.password).not.toBe(FORM.password);
    expect(change.password.length).toBeGreaterThan(40);
    expect(change.user_metadata).toEqual({
      org_name: null,
      display_name: null,
      phone: null,
      sms_consent: null,
    });
    expect(change.app_metadata).toEqual({ [SIGNUP_ORG_PENDING]: null });
    expect(change).not.toHaveProperty("email_confirm");
    expect(wait).toHaveBeenCalledTimes(1);
    expect(c.auth.auth.resetPasswordForEmail).toHaveBeenCalledWith(
      FORM.email,
      expect.objectContaining({ redirectTo: expect.stringMatching(/\/reset-password$/) }),
    );
  });

  it("does not report success when the older password could not be replaced", async () => {
    const c = clients({ user: WAITING }, { updateError: { status: 500 } });
    await expect(run(c)).rejects.toThrow(SIGNUP_FAILED);
    expect(c.auth.auth.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("does not report success when the set-password email did not go", async () => {
    const c = clients({ user: WAITING }, { resetError: { message: "smtp down", status: 500 } });
    await expect(run(c)).rejects.toThrow(SIGNUP_FAILED);
  });
});

describe("every address gets the same answer", () => {
  it.each([
    ["a confirmed account (the auth server's stand-in)", { user: user({ identities: [] }) }],
    ["an older server saying it is registered", { error: { message: "User already registered" } }],
    [
      "the one-email-per-second answer",
      { error: { message: "For security purposes, you can only request this after 1 second." } },
    ],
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
