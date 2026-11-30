// What an auth email may carry, and what the email paths may log.
//
// Anybody can ask the auth server for a confirmation email to an address, and
// chooses where its link goes. So no confirmation email gets a working link or
// code, no auth email carries an invitation, and the one link that finishes a
// sign-up is the set-password link. No log line holds any part of an address.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const h = vi.hoisted(() => ({
  payload: null as unknown,
  badSignature: false,
  enqueueError: null as unknown,
  queued: [] as Record<string, string>[],
}));

vi.mock("standardwebhooks", () => ({
  Webhook: class {
    verify() {
      if (h.badSignature) throw new Error('Unexpected token in "casey.lee@acme.test"');
      return h.payload;
    }
  },
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: () => ({ insert: async () => ({ error: null }) }),
    rpc: async (_name: string, args: { payload: Record<string, string> }) => {
      h.queued.push(args.payload);
      return { error: h.enqueueError };
    },
  }),
}));

const { Route } = await import("@/routes/email/auth/webhook");
const { authEmailLink, hostedVerifyUrl, withoutInvitation } =
  await import("@/lib/auth-email-links");
const { errorTag } = await import("@/lib/error-tag");

const ADDRESS = "casey.lee@acme.test";
const INVITE = "invite-token-from-a-stranger";
const HASH = "pkce_hash_123";
const CODE = "482913";

const post = (Route.options as any).server.handlers.POST as (a: {
  request: Request;
}) => Promise<Response>;

async function hook(
  type: string,
  user: Record<string, unknown> = {},
  redirectTo = `https://app.houndstack.com/auth?invite=${INVITE}`,
) {
  h.payload = {
    user: { email: ADDRESS, ...user },
    email_data: {
      token: CODE,
      token_hash: HASH,
      redirect_to: redirectTo,
      email_action_type: type,
      site_url: "https://app.houndstack.com",
    },
  };
  const res = await post({
    request: new Request("https://app.houndstack.com/email/auth/webhook", {
      method: "POST",
      body: "{}",
    }),
  });
  return { res, mail: h.queued.at(-1)! };
}

/** Percent-escapes undone one at a time: an email's HTML holds bare "%" too. */
const unescaped = (s: string) =>
  s.replace(/%([0-9a-f]{2})/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));

const lines: unknown[][] = [];
beforeEach(() => {
  h.badSignature = false;
  h.enqueueError = null;
  h.queued.length = 0;
  lines.length = 0;
  vi.stubEnv("AUTH_HOOK_SECRET", "v1,whsec_dGVzdA==");
  vi.stubEnv("SERVICE_ROLE_KEY", "sb_secret_test");
  for (const level of ["log", "warn", "error", "info"] as const) {
    vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void lines.push(a));
  }
});

describe("a sign-up confirmation email", () => {
  it.each(["signup", "email"])("%s: no token, no code, no invitation", async (type) => {
    const { res, mail } = await hook(type);
    expect(res.status).toBe(200);
    expect(mail.subject).toBe("Finish signing up");
    const whole = `${mail.html}\n${mail.text}`;
    expect(whole).toContain("https://app.houndstack.com/reset-password?finish=signup");
    for (const secret of [HASH, CODE, INVITE, "/auth/v1/verify"]) {
      expect(whole).not.toContain(secret);
    }
  });
});

describe("a set-password email", () => {
  it("says it finishes a sign-up when the address was never confirmed", async () => {
    const { mail } = await hook("recovery", {}, "https://app.houndstack.com/reset-password");
    expect(mail.subject).toBe("Set your password to finish signing up");
    expect(mail.html).toContain(`/reset-password?token_hash=${HASH}&amp;type=recovery`);
    expect(mail.text).toMatch(/set your password/i);
  });

  it.each([
    ["email_confirmed_at", { email_confirmed_at: "2026-11-30T12:00:00Z" }],
    ["confirmed_at", { confirmed_at: "2026-11-30T12:00:00Z" }],
  ])("is an ordinary reset once confirmed (%s)", async (_l, user) => {
    const { mail } = await hook("recovery", user);
    expect(mail.subject).toBe("Reset your password");
    expect(`${mail.html}${mail.text}`).not.toContain(INVITE);
  });
});

describe("no auth email carries an invitation somebody else chose", () => {
  it.each([
    `https://app.houndstack.com/auth?invite=${INVITE}`,
    `https://app.houndstack.com/get-started?x=1&invite=${INVITE}`,
    `https://app.houndstack.com/invite/${INVITE}`,
    `https://app.houndstack.com/Invite/${INVITE}`,
    `houndstack://auth?invite=${INVITE}`,
  ])("%s", async (redirectTo) => {
    expect(withoutInvitation(redirectTo)).not.toContain(INVITE);
    for (const type of ["magiclink", "email_change", "invite", "recovery", "signup"]) {
      const link = authEmailLink({
        supabaseUrl: "https://api.houndstack.com",
        tokenHash: HASH,
        type,
        redirectTo,
        siteUrl: "https://app.houndstack.com",
        appOrigin: "https://app.houndstack.com",
      });
      expect(unescaped(link)).not.toContain(INVITE);
    }
    const { mail } = await hook("magiclink", {}, redirectTo);
    expect(unescaped(`${mail.html}${mail.text}`)).not.toContain(INVITE);
  });

  it("a redirect with none is left exactly as it was", () => {
    for (const url of ["https://app.houndstack.com", "not a url", "houndstack://auth?x=1"]) {
      expect(withoutInvitation(url)).toBe(url);
    }
    expect(
      hostedVerifyUrl({
        supabaseUrl: "https://api.houndstack.com/",
        tokenHash: HASH,
        type: "magiclink",
        redirectTo: "",
        siteUrl: null,
        appOrigin: "https://app.houndstack.com",
      }),
    ).toContain("redirect_to=https%3A%2F%2Fapp.houndstack.com");
  });
});

describe("the hook's logs", () => {
  const noAddress = () => {
    const text = JSON.stringify(lines);
    for (const part of [ADDRESS, "casey", "lee@", "acme", "@", HASH, CODE, INVITE]) {
      expect(text).not.toContain(part);
    }
  };

  it("hold no part of the address when it sends", async () => {
    await hook("recovery");
    expect(lines.length).toBeGreaterThan(0);
    noAddress();
  });

  it("nor when the queue refuses and quotes it", async () => {
    h.enqueueError = { code: "23505", message: `duplicate key (${ADDRESS})`, details: ADDRESS };
    const { res } = await hook("signup");
    expect(res.status).toBe(500);
    expect(JSON.stringify(lines)).toContain("23505");
    noAddress();
  });

  it("nor when the request cannot be verified", async () => {
    h.badSignature = true;
    const { res } = await hook("signup");
    expect(res.status).toBe(401);
    noAddress();
  });
});

describe("errorTag", () => {
  it("passes on a code or a status, never text", () => {
    expect(errorTag({ code: "over_email_send_rate_limit", message: ADDRESS })).toBe(
      "over_email_send_rate_limit",
    );
    expect(errorTag({ code: ADDRESS, status: 422 })).toBe("422");
    expect(errorTag(new Error(ADDRESS))).toBe("unknown");
    expect(errorTag(ADDRESS)).toBe("unknown");
    expect(errorTag(undefined)).toBe("unknown");
  });
});

// The other email paths, swept as source: a log call may name an error only
// through errorTag, and may not name a recipient at all.
describe("the email paths' log calls", () => {
  const FILES = [
    "src/routes/email/auth/webhook.ts",
    "src/routes/email/queue/process.ts",
    "src/routes/email/suppression.ts",
    "src/routes/email/transactional/send.ts",
    "src/routes/email/unsubscribe.ts",
    "src/lib/email/enqueue.server.ts",
    "src/lib/auth-entry.functions.ts",
    "src/lib/signup-marker.ts",
  ];

  function logCalls(src: string): string[] {
    return [...src.matchAll(/console\.\w+\(/g)].map((m) => {
      let i = m.index + m[0].length;
      for (let depth = 1; depth; i++) depth += src[i] === "(" ? 1 : src[i] === ")" ? -1 : 0;
      return src.slice(m.index + m[0].length, i - 1);
    });
  }

  it.each(FILES)("%s", (file) => {
    const src = readFileSync(join(import.meta.dirname, "..", file), "utf8");
    const calls = logCalls(src);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      const values = call
        .replace(/\/\/.*$/gm, "")
        .replace(/e instanceof AccountLookupError \? e\.message : errorTag\(e\)/g, "")
        .replace(/errorTag\(\w+\)/g, "")
        // Names of unset environment variables.
        .replace(/\$\{missing\.join\(", "\)\}/g, "")
        // WebhookVerificationError's own fixed text.
        .replace(/\{ message: err\.message \}/g, "")
        .replace(/"[^"]*"|`[^`$]*`/g, "");
      expect(values, call).not.toMatch(
        /\b(e|err|\w*[Ee]rror|message|recipient\w*|email|to|user|address|token|payload\.to)\b(?!\s*:)/,
      );
    }
  });
});
