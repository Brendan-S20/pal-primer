// A failure log in the platform Stripe, late-check, texting-status and Twilio
// hooks carries a label, ids that hold no customer data and an error CODE
// (errorTag), never an error's text, a whole error object or a stack: a
// database or provider message can quote the address or card detail it failed
// on. A twin of the guard on the Stripe and nightly hooks; the platform
// webhook's signature answers are pinned too, since their log line changed.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { stripeSignature } from "./helpers/fake-supabase";

const HOOKS = join(__dirname, "..", "src", "routes", "api", "public", "hooks");
const files = ["platform-stripe.ts", "late-check.ts", "texting-status.ts", "twilio.ts"];

/** The text of every console.error / console.warn call, parens balanced. */
function logCalls(src: string): string[] {
  const out: string[] = [];
  const re = /console\.(?:error|warn)\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let depth = 1;
    let i = re.lastIndex;
    while (i < src.length && depth > 0) {
      if (src[i] === "(") depth++;
      else if (src[i] === ")") depth--;
      i++;
    }
    out.push(src.slice(m.index, i));
  }
  return out;
}

describe("remaining webhook failure logs hold a code, not an error's text (guard)", () => {
  it.each(files)("%s", (name) => {
    const calls = logCalls(readFileSync(join(HOOKS, name), "utf8"));
    expect(calls.length).toBeGreaterThan(0);
    const bad = calls.filter(
      (c) =>
        /\.message\b/.test(c) ||
        /,\s*(?:e|err|error|msg|\w*Err|\w*Error)\s*,?\s*\)$/.test(c) ||
        /\.stack\b/.test(c),
    );
    expect(bad).toEqual([]);
  });
});

type Handler = (ctx: { request: Request }) => Promise<Response>;

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));

async function platformPost(headers: Record<string, string>, body = "{}") {
  const mod = await import("@/routes/api/public/hooks/platform-stripe");
  const POST = (mod.Route as unknown as { options: { server: { handlers: { POST: Handler } } } })
    .options.server.handlers.POST;
  const res = await POST({
    request: new Request("https://app.houndstack.com/api/public/hooks/platform-stripe", {
      method: "POST",
      headers,
      body,
    }),
  });
  return { status: res.status, text: await res.text() };
}

describe("the platform Stripe webhook answers a bad signature exactly as before", () => {
  const env = { ...process.env };

  it("not configured: 501, no signature: 400, wrong signature: 401 with a log holding no text", async () => {
    delete process.env.PLATFORM_STRIPE_SECRET_KEY;
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.PLATFORM_STRIPE_WEBHOOK_SECRET;
    expect(await platformPost({})).toEqual({ status: 501, text: "Platform Stripe not configured" });

    process.env.PLATFORM_STRIPE_SECRET_KEY = "sk_test_not_real_for_tests_only";
    process.env.PLATFORM_STRIPE_WEBHOOK_SECRET = "whsec_test_not_real";
    expect(await platformPost({})).toEqual({ status: 400, text: "Missing signature" });

    const log: unknown[][] = [];
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void log.push(a));
    const body = JSON.stringify({ id: "evt_1", type: "x", note: "pat@example.test" });
    const r = await platformPost(
      { "stripe-signature": stripeSignature(body, "whsec_a_different_secret") },
      body,
    );
    expect(r).toEqual({ status: 401, text: "Invalid signature" });
    const logged = log
      .map((a) => a.map((x) => (typeof x === "string" ? x : String(x))).join(" "))
      .join("\n");
    expect(logged).toContain("Platform webhook signature failed");
    expect(logged).not.toContain("@");
    expect(logged).not.toContain("pat");
    Object.assign(process.env, env);
  });
});
