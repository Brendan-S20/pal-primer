import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// #1479. The user directory's account actions rethrew the auth service's and
// the email provider's own text, and the toasts showed it. Each failure now
// shows one plain sentence; the raw text goes to the log by code or status
// only. Drives the real handlers against a stand-in service-role client.

const ROOT = join(import.meta.dirname, "..");
const USER = "0f000000-0000-4000-8000-0000000000a1";
const RAW = "duplicate key value violates unique constraint users_email_key; resend 422 {\"to\":\"ann@example.test\"}";

let context: { supabase: unknown; userId: string };
vi.mock("@tanstack/react-start", () => ({
  createServerOnlyFn: (fn: unknown) => fn,
  createServerFn: () => {
    let validate = (data: unknown): unknown => data;
    const builder: any = {
      middleware: () => builder,
      inputValidator: (v: typeof validate) => ((validate = v), builder),
      handler:
        (handler: any) =>
        async ({ data }: { data: unknown }) =>
          handler({ data: validate(data), context }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));

const h = vi.hoisted(() => ({
  getUser: { data: { user: { id: "u", email: "ann@example.test", phone: "" } }, error: null } as any,
  update: { error: null } as any,
  link: { data: { properties: { action_link: "https://x.test/l" } }, error: null } as any,
  listFactors: { data: { factors: [{ id: "f1" }] }, error: null } as any,
  deleteFactor: { error: null } as any,
  members: { data: { user_id: "u", role: "owner" }, error: null } as any,
  resend: { ok: true, status: 200, body: "" },
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    auth: {
      admin: {
        getUserById: async () => h.getUser,
        updateUserById: async () => h.update,
        generateLink: async () => h.link,
        mfa: { listFactors: async () => h.listFactors, deleteFactor: async () => h.deleteFactor },
      },
    },
    from: () => {
      const b: any = {
        select: () => b,
        eq: () => b,
        maybeSingle: async () => h.members,
        insert: async () => ({ error: null }),
      };
      return b;
    },
  },
}));

const dir = await import("@/lib/platform-directory.functions");
const plat = await import("@/lib/platform.functions");
const { USER_MESSAGES } = await import("@/lib/platform-user-messages");
const { readableError } = await import("@/lib/readable-error");

const authErr = (code: string, message = RAW) => ({ code, status: 422, message });
const call = (fn: unknown, data: unknown) => (fn as any)({ data });
const say = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("expected a failure");
};
const noRaw = (s: string) => expect(s).not.toMatch(/duplicate key|constraint|users_email_key|resend|422|ann@example|\{/i);

let logged: string[];
beforeEach(() => {
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void logged.push(a.join(" ")));
  context = {
    supabase: { rpc: async () => ({ data: true, error: null }) },
    userId: "0f000000-0000-4000-8000-0000000000ad",
  };
  h.getUser = { data: { user: { id: "u", email: "ann@example.test", phone: "" } }, error: null };
  h.update = { error: null };
  h.link = { data: { properties: { action_link: "https://x.test/l" } }, error: null };
  h.listFactors = { data: { factors: [{ id: "f1" }] }, error: null };
  h.deleteFactor = { error: null };
  h.members = { data: { user_id: "u", role: "owner" }, error: null };
  h.resend = { ok: true, status: 200, body: "" };
  process.env.RESEND_API_KEY = "";
  vi.stubGlobal("fetch", async () => ({
    ok: h.resend.ok,
    status: h.resend.status,
    text: async () => h.resend.body,
  }));
});

describe("sendPasswordReset", () => {
  it("says one sentence when the account lookup, the link or the email fails", async () => {
    h.getUser = { data: { user: null }, error: authErr("unexpected_failure") };
    expect(await say(call(dir.sendPasswordReset, { userId: USER }))).toBe(USER_MESSAGES.resetNotSent);
    h.getUser = { data: { user: { email: "ann@example.test" } }, error: null };
    h.link = { data: null, error: authErr("unexpected_failure") };
    expect(await say(call(dir.sendPasswordReset, { userId: USER }))).toBe(USER_MESSAGES.resetNotSent);
    h.link = { data: { properties: {} }, error: null };
    expect(await say(call(dir.sendPasswordReset, { userId: USER }))).toBe(USER_MESSAGES.resetNotSent);
    h.link = { data: { properties: { action_link: "https://x.test/l" } }, error: null };
    process.env.RESEND_API_KEY = "re_test";
    h.resend = { ok: false, status: 422, body: RAW };
    const m = await say(call(dir.sendPasswordReset, { userId: USER }));
    expect(m).toBe("The password reset email could not be sent. Try again.");
    noRaw(m);
    expect(logged.join("\n")).not.toMatch(/duplicate key|ann@example/);
    expect(logged.join("\n")).toContain("422");
  });
});

describe("updatePlatformUserEmail", () => {
  const run = () => say(call(dir.updatePlatformUserEmail, { userId: USER, email: "new@example.test" }));
  it("names a real duplicate, and nothing else", async () => {
    h.update = { error: authErr("email_exists") };
    expect(await run()).toBe("That email is already in use.");
  });
  it("is generic for any other refusal, with no raw text on screen", async () => {
    h.update = { error: authErr("unexpected_failure") };
    const m = await run();
    expect(m).toBe("That email could not be changed. Try again.");
    noRaw(m);
    h.getUser = { data: { user: null }, error: authErr("unexpected_failure") };
    expect(await run()).toBe(USER_MESSAGES.emailNotChanged);
  });
});

describe("updatePlatformUserPhone", () => {
  const run = () => say(call(dir.updatePlatformUserPhone, { userId: USER, phone: "+15555550123" }));
  it("names an invalid number only on a real refusal", async () => {
    h.update = { error: authErr("validation_failed") };
    expect(await run()).toBe("That phone number is not valid.");
    h.update = { error: authErr("unexpected_failure") };
    const m = await run();
    expect(m).toBe("That phone number could not be changed. Try again.");
    noRaw(m);
  });
});

describe("removePlatformUserMfa", () => {
  it("says one sentence for a failed list or a failed factor", async () => {
    h.listFactors = { data: null, error: authErr("unexpected_failure") };
    expect(await say(call(dir.removePlatformUserMfa, { userId: USER }))).toBe(USER_MESSAGES.mfaNotRemoved);
    h.listFactors = { data: { factors: [{ id: "f1" }] }, error: null };
    h.deleteFactor = { error: authErr("unexpected_failure") };
    const m = await say(call(dir.removePlatformUserMfa, { userId: USER }));
    expect(m).toBe("Two-step sign-in could not be removed. Try again.");
    noRaw(m);
  });
});

describe("startImpersonation", () => {
  it("says the account could not be opened, with no raw text", async () => {
    h.getUser = { data: { user: null }, error: authErr("unexpected_failure") };
    const m = await say(
      call(plat.startImpersonation, {
        organization_id: "0f000000-0000-4000-8000-0000000000b1",
        target_user_id: USER,
      }),
    );
    expect(m).toBe("That account could not be opened. Try again.");
    noRaw(m);
  });
});

describe("what the screen does with it", () => {
  it("a failed admin check shows the toast's own fallback, not the database's words", async () => {
    context = { supabase: { rpc: async () => ({ data: null, error: { message: RAW, code: "42501" } }) }, userId: "u" };
    const m = await say(call(dir.sendPasswordReset, { userId: USER }));
    expect(readableError(new Error(m), USER_MESSAGES.resetNotSent)).toBe(USER_MESSAGES.resetNotSent);
  });

  it("both reset toasts and the load line use the sentences, never e.message", () => {
    const src = readFileSync(join(ROOT, "src/routes/platform.users.tsx"), "utf8");
    expect(src).not.toMatch(/toast\.error\(e\.message\)/);
    expect(src).not.toMatch(/q\.error\.message/);
    expect(src).toContain("USER_MESSAGES.pageNotLoaded");
    expect(src.match(/readableError\(e, USER_MESSAGES\.resetNotSent\)/g)).toHaveLength(2);
  });

  it("the sentences are the approved list", () => {
    expect(Object.values(USER_MESSAGES)).toEqual([
      "The password reset email could not be sent. Try again.",
      "That email could not be changed. Try again.",
      "That email is already in use.",
      "That phone number could not be changed. Try again.",
      "That phone number is already in use.",
      "That phone number is not valid.",
      "Two-step sign-in could not be removed. Try again.",
      "That account could not be opened. Try again.",
      "This page could not load. Try again.",
    ]);
  });
});
