// A failure log in the Stripe and nightly webhooks carries a label, ids that
// hold no customer data (the Stripe event id and type, an invoice or signup
// id) and an error CODE (errorTag), never an error's text, a whole error
// object or a stack: a database or provider message can quote the address or
// card detail it failed on. A twin of the guard on the portal and public
// handlers; the signature answers are pinned too, since their log line changed.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { stripeSignature } from "./helpers/fake-supabase";

const HOOKS = join(__dirname, "..", "src", "routes", "api", "public", "hooks");
const files = ["stripe.ts", "nightly.ts"];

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

describe("webhook failure logs hold a code, not an error's text (guard)", () => {
  it.each(files)("%s", (name) => {
    const calls = logCalls(readFileSync(join(HOOKS, name), "utf8"));
    expect(calls.length).toBeGreaterThan(5);
    const bad = calls.filter(
      (c) =>
        /\.message\b/.test(c) ||
        /,\s*(?:e|err|error|\w*Err|\w*Error)\s*,?\s*\)$/.test(c) ||
        /\.stack\b/.test(c),
    );
    expect(bad).toEqual([]);
  });
});

type PostCtx = { request: Request };
type Handler = (ctx: PostCtx) => Promise<Response>;

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));

async function stripePost(headers: Record<string, string>, body = "{}") {
  const mod = await import("@/routes/api/public/hooks/stripe");
  const POST = (mod.Route as unknown as { options: { server: { handlers: { POST: Handler } } } })
    .options.server.handlers.POST;
  const res = await POST({
    request: new Request("https://app.houndstack.com/api/public/hooks/stripe", {
      method: "POST",
      headers,
      body,
    }),
  });
  return { status: res.status, text: await res.text() };
}

describe("the Stripe webhook answers a bad signature exactly as before", () => {
  const env = { ...process.env };
  const log: unknown[][] = [];

  it("not configured: 500 'Stripe not configured'", async () => {
    delete process.env.STRIPE_CONNECT_SECRET_KEY;
    delete process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await stripePost({})).toEqual({ status: 500, text: "Stripe not configured" });
  });

  it("no signature: 400 'Missing signature'", async () => {
    process.env.STRIPE_CONNECT_SECRET_KEY = "sk_test_not_real_for_tests_only";
    process.env.STRIPE_CONNECT_WEBHOOK_SECRET = "whsec_test_not_real";
    expect(await stripePost({})).toEqual({ status: 400, text: "Missing signature" });
  });

  it("a wrong signature: 401 'Invalid signature', and the log holds no text", async () => {
    process.env.STRIPE_CONNECT_SECRET_KEY = "sk_test_not_real_for_tests_only";
    process.env.STRIPE_CONNECT_WEBHOOK_SECRET = "whsec_test_not_real";
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void log.push(a));
    const body = JSON.stringify({ id: "evt_1", type: "x", note: "pat@example.test" });
    const r = await stripePost(
      { "stripe-signature": stripeSignature(body, "whsec_a_different_secret") },
      body,
    );
    expect(r).toEqual({ status: 401, text: "Invalid signature" });
    const logged = log.map((a) => a.map((x) => (typeof x === "string" ? x : String(x))).join(" "));
    expect(logged.join("\n")).toContain("Webhook signature verification failed");
    expect(logged.join("\n")).not.toContain("@");
    expect(logged.join("\n")).not.toContain("pat");
    Object.assign(process.env, env);
  });
});
