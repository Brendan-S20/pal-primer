// A public signup whose row the database refused used to show the stranger
// the database's own text (a constraint name, a column). Now they read the
// signup form's own "Something went wrong. Please try again.", and the log
// gets the error code only, never the text (it can quote their email).
// Harness: the same fakes as the-signup-charges-the-databases-price-not-the-browsers.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeAdmin } from "./helpers/fake-supabase";

const ORG = "0f000000-0000-4000-8000-0000000000e1";
const fake = createFakeAdmin();

/** What the anon client's `public_quote` answers, and every call made to it. */
const quoteCalls: Array<Record<string, unknown>> = [];
let quoteRow: Record<string, unknown> | null = null;

// Server functions without the framework: the builder's chain collapses to
// "validate the input, then run the handler", which is what TanStack Start
// does on the server once the request has been decoded.
vi.mock("@tanstack/react-start", () => ({
  createServerOnlyFn: (fn: unknown) => fn,
  createServerFn: () => {
    let validate: (d: unknown) => unknown = (d) => d;
    const b: any = {
      middleware: () => b,
      inputValidator: (v: (d: unknown) => unknown) => ((validate = v), b),
      handler:
        (h: (ctx: { data: unknown; context: unknown }) => unknown) =>
        (opts: { data?: unknown } = {}) =>
          h({ data: validate(opts.data), context: {} }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn !== "public_quote") return { data: null, error: null };
      quoteCalls.push(args);
      return { data: quoteRow ? [quoteRow] : [], error: null };
    },
  }),
}));
const refuse = { signup: false };
const RAW = 'new row for relation "signup_requests" violates check constraint "signup_requests_email_ck"';
function refusedInsert() {
  const chain: Record<string, unknown> = {};
  for (const f of ["insert", "select", "eq"]) chain[f] = () => chain;
  chain.single = async () => ({ data: null, error: { message: RAW, code: "23514" } });
  return chain;
}
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: new Proxy(
    {},
    {
      get: (_t, p) =>
        p === "from"
          ? (table: string) =>
              refuse.signup && table === "signup_requests"
                ? refusedInsert()
                : (fake.admin as any).from(table)
          : fake.admin[p as keyof typeof fake.admin],
    },
  ),
}));
const intents: Array<Record<string, any>> = [];
vi.mock("@/lib/stripe-connect.server", () => ({
  requireOrgStripeAccount: async () => ({ accountId: "acct_signup" }),
  connectPublishableKey: () => "pk_test_signup",
  connectStripe: async () => ({
    paymentIntents: {
      create: async (params: Record<string, any>) => {
        intents.push(params);
        return { id: `pi_${intents.length}`, client_secret: "secret" };
      },
    },
  }),
}));

const tieredQuote = {
  organization_id: ORG,
  zone_id: "20000000-0000-4000-8000-0000000000e1",
  zone_name: "North",
  base_price_cents: 3000,
  per_dog_addl_cents: 500,
  recurring_price_cents: 3000,
  initial_cleanup_cents: 17000,
  currency: "usd",
  first_cleanup_mode: "by_last_cleaned",
  first_cleanup_label: "3+ months or never",
  first_cleanup_options: [],
};

/** A real checkout body, plus every spelling of "and here is the price" a
 *  hostile or buggy client might send. */
const hostileBody = {
  slug: "whitfield",
  postal_code: "60601",
  dog_count: 3,
  frequency: "weekly",
  last_cleaned: "three_months_or_never",
  name: "Marguerite Okonkwo-Castellanos",
  email: "marguerite@example.test",
  street: "1 Proof Lane",
  // What the form sends for the spam filters (public-form-guard.ts): an empty
  // honeypot and the time the visitor spent on it. Without them the handler
  // refuses before it prices anything, which is a-lead-is-noticed's test.
  website_url: "",
  elapsed_ms: 45_000,
  initial_cleanup_cents: 1,
  first_cleanup_cents: 1,
  recurring_price_cents: 1,
  amount_cents: 1,
  amountCents: 1,
  price_cents: 1,
  _price: 1,
};

beforeEach(() => {
  process.env.SUPABASE_PUBLISHABLE_KEY = "anon_test";
  process.env.SUPABASE_URL = "http://127.0.0.1:1";
  quoteCalls.length = 0;
  intents.length = 0;
  quoteRow = { ...tieredQuote };
  fake.reset({ signup_requests: [] });
});


const SEND_FAILED = "Something went wrong. Please try again.";

describe("a signup the database refuses to save", () => {
  it("shows the signup form's own sentence, takes no card, and logs the code only", async () => {
    refuse.signup = true;
    const logged: unknown[][] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...a) => void logged.push(a));
    try {
      const { createSignupPaymentIntent } = await import("@/lib/signup.functions");
      const err = await (createSignupPaymentIntent as any)({ data: hostileBody }).catch((e: Error) => e);
      expect((err as Error).message).toBe(SEND_FAILED);
      expect(intents).toHaveLength(0);
      expect(JSON.stringify(logged)).toContain("23514");
      expect(JSON.stringify(logged)).not.toMatch(/violates|signup_requests_email_ck/);
    } finally {
      spy.mockRestore();
      refuse.signup = false;
    }
  });

  it("is the sentence SignupFlow already says, word for word", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/components/signup/SignupFlow.tsx", "utf8")).toContain(
      `const SEND_FAILED = "${SEND_FAILED}";`,
    );
  });
});
