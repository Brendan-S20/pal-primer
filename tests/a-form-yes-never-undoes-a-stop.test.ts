// Anyone can type somebody else's number into a form, so a yes from the booking
// link's box or a website's box never undoes a STOP. Only the person texting
// START or UNSTOP does.
//
// Driven through the shipped Twilio and Stripe hooks, with the database
// function taken from the migration and run in a Postgres this file starts for
// itself and deletes. Nothing is applied to any other database.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeAdmin, stripeSignature, type Row } from "./helpers/fake-supabase";
import { optedOutByStop } from "@/lib/sms-keywords";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const ROOT = join(import.meta.dirname, "..");
const migration = (p: string) => readFileSync(join(ROOT, "supabase/migrations", p), "utf8");
const WEBHOOK_SECRET = "whsec_test_form_yes_do_not_use_anywhere_real";
const ORG = "0f000000-0000-4000-8000-000000005709";
const ACCOUNT = "acct_form_yes";
const CLIENT = "c0000000-0000-4000-8000-000000005709";
const SIGNUP = "5f000000-0000-4000-8000-000000005709";
const NUMBER = "+18885550100";
const PHONE = "+13135550142";
const WORDING = "Yes, text me about my service. Reply STOP to opt out.";

const fake = createFakeAdmin();
const sendText = vi.fn();
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: new Proxy({}, { get: (_t, p) => fake.admin[p as keyof typeof fake.admin] }),
}));
vi.mock("@/lib/stripe-connect.server", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveOrgStripeAccount: async () => ({ accountId: ACCOUNT }),
  collectingOrgIdFor: async (orgId: string) => orgId,
}));
vi.mock("@/lib/activity.server", () => ({ logActivity: async () => {} }));
vi.mock("@/lib/email/enqueue.server", () => ({ enqueueAppEmail: async () => ({ ok: true }) }));
vi.mock("@/lib/visit-generation.server", () => ({ generateVisitHorizon: async () => 0 }));
vi.mock("@/lib/portal-links.server", () => ({ buildPortalLink: async () => "https://x.test/p" }));
vi.mock("@/lib/twilio.server", () => ({ sendTwilioSms: sendText }));
vi.mock("@/lib/twilio-credentials.server", () => ({
  endCustomerSmsSender: async () => null,
  platformAccountHolderFrom: () => null,
}));
vi.mock("@/lib/twilio-inbound-auth.server", () => ({
  verifyTwilioInbound: async () => ({ ok: true }),
}));
vi.mock("@/lib/sms-usage.server", () => ({
  recordSmsSegments: async () => {},
  twimlReplySid: (s: string) => s,
}));
vi.mock("@/lib/notify-center.server", () => ({ notifyRoles: async () => {} }));

// ── A Postgres of this file's own ───────────────────────────────────────────

function findBin(): string | null {
  const dirs = ["/opt/homebrew/opt/postgresql@18/bin", "/opt/homebrew/opt/postgresql@17/bin"];
  if (existsSync("/usr/lib/postgresql"))
    dirs.push(...readdirSync("/usr/lib/postgresql").map((v) => `/usr/lib/postgresql/${v}/bin`));
  return dirs.find((d) => existsSync(join(d, "initdb"))) ?? null;
}
const BIN = process.getuid?.() === 0 ? null : findBin();
if (!BIN) console.warn("\n  SKIPPED: the STOP proofs did NOT run. No initdb was found.\n");

let dir = "";
const run = (cmd: string, args: string[], input?: string) => {
  const r = spawnSync(join(BIN!, cmd), args, {
    encoding: "utf8",
    input,
    env: { ...process.env, LC_ALL: "C" },
    // pg_ctl's server inherits these pipes; ignore them so the call returns.
    stdio: cmd === "pg_ctl" ? "ignore" : "pipe",
    timeout: 60_000,
  });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${r.stderr ?? r.status}`);
  return (r.stdout ?? "").trim();
};
const sql = (text: string) =>
  run(
    "psql",
    ["-h", dir, "-U", "postgres", "-d", "postgres", "-XqAt", "-v", "ON_ERROR_STOP=1"],
    text,
  );
const q = (v: unknown) => (v == null ? "NULL" : `'${String(v).replace(/'/g, "''")}'`);

/** record_client_sms_consent over the fake's client rows: copied in, the real
 *  function run, the columns it writes copied back. */
function recordConsent(args: Record<string, unknown>) {
  const rows = fake.tables.clients;
  sql(
    `TRUNCATE public.clients;` +
      rows
        .map(
          (c) =>
            `INSERT INTO public.clients (id, organization_id, primary_phone, sms_opt_out) VALUES
             (${q(c.id)}, ${q(c.organization_id)}, ${q(c.primary_phone)}, ${c.sms_opt_out === true});`,
        )
        .join("") +
      `SELECT public.record_client_sms_consent(${q(args._client_id)}, ${q(args._text)}, ${q(args._source)});`,
  );
  const [optOut, text, source] = sql(
    `SELECT sms_opt_out, sms_consent_text, sms_consent_source FROM public.clients WHERE id = ${q(args._client_id)}`,
  ).split("|");
  Object.assign(
    rows.find((c) => c.id === args._client_id)!,
    {
      sms_opt_out: optOut === "t",
      sms_consent_text: text,
      sms_consent_source: source,
    },
  );
}

beforeAll(async () => {
  process.env.STRIPE_CONNECT_SECRET_KEY = "sk_test_form_yes_placeholder";
  process.env.STRIPE_CONNECT_WEBHOOK_SECRET = WEBHOOK_SECRET;
  await import("@/integrations/supabase/client.server");
  await import("@/lib/stripe-connect.server");
  if (!BIN) return;
  dir = mkdtempSync("/tmp/hs-stop-");
  run("initdb", ["-D", join(dir, "data"), "-U", "postgres", "--auth=trust"]);
  run("pg_ctl", [
    "-D",
    join(dir, "data"),
    "-o",
    `-k ${dir} -c listen_addresses=`,
    "-l",
    join(dir, "log"),
    "-w",
    "start",
  ]);
  const phoneDigits = migration(
    "20260805020000_clients-were-texted-unless-they-objected.sql",
  ).match(/CREATE OR REPLACE FUNCTION public\.phone_digits[\s\S]*?\$\$;[^\n]*/)![0];
  const record = migration(
    "20261207110000_a-website-box-answer-is-kept-with-the-request.sql",
  ).match(/CREATE OR REPLACE FUNCTION public\.record_client_sms_consent[\s\S]*?\n\$\$;/)![0];
  sql(`
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
    CREATE FUNCTION public.can_write_org(uuid, uuid) RETURNS boolean LANGUAGE sql AS 'SELECT true';
    CREATE TABLE public.clients (
      id uuid PRIMARY KEY, organization_id uuid, primary_phone text,
      sms_opt_out boolean NOT NULL DEFAULT false, sms_consent_at timestamptz,
      sms_consent_phone text, sms_consent_text text, sms_consent_source text);
    ${phoneDigits}
    ${record}
  `);
});

afterAll(() => {
  if (!dir) return;
  run("pg_ctl", ["-D", join(dir, "data"), "-m", "immediate", "-w", "stop"]);
  rmSync(dir, { recursive: true, force: true });
});

// ── The two hooks ───────────────────────────────────────────────────────────

type Handler = (ctx: { request: Request }) => Promise<Response>;
const handlerOf = (mod: { Route: unknown }) =>
  (mod.Route as { options: { server: { handlers: { POST: Handler } } } }).options.server.handlers
    .POST;

let sid = 0;
async function text(body: string) {
  const post = handlerOf(await import("@/routes/api/public/hooks/twilio"));
  await post({
    request: new Request("https://app.example.com/api/public/hooks/twilio", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ From: PHONE, To: NUMBER, Body: body, MessageSid: `SM${++sid}` }),
    }),
  });
}

/** A paid signup with a yes, delivered to the Stripe hook. */
async function paidSignup(source: "host_page" | null, email = "pat@example.test") {
  fake.tables.signup_requests = [
    {
      id: SIGNUP,
      organization_id: ORG,
      status: "pending",
      name: "Pat Example",
      email,
      phone: "(313) 555-0142",
      street: "1 Proof Lane",
      city: "Detroit",
      region: "MI",
      postal_code: "48201",
      dog_count: 1,
      frequency: "weekly",
      recurring_price_cents: 2500,
      initial_cleanup_cents: 0,
      currency: "usd",
      refunded_at: null,
      provisioned_client_id: null,
      sms_consent: source ? true : null,
      sms_consent_source: source,
      sms_consent_text: WORDING,
      sms_consent_phone: "(313) 555-0142",
    },
  ];
  const body = JSON.stringify({
    id: `evt_${++sid}`,
    object: "event",
    type: "payment_intent.succeeded",
    account: ACCOUNT,
    data: {
      object: {
        id: `pi_${sid}`,
        amount: 2500,
        currency: "usd",
        metadata: { signup_request_id: SIGNUP, organization_id: ORG, source: "signup_inline" },
      },
    },
  });
  const post = handlerOf(await import("@/routes/api/public/hooks/stripe"));
  const res = await post({
    request: new Request("https://app.houndstack.com/api/public/hooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": stripeSignature(body, WEBHOOK_SECRET) },
      body,
    }),
  });
  expect(res.status).toBe(200);
}

const client = (id = CLIENT) => fake.tables.clients.find((c) => c.id === id) as Row;

beforeEach(() => {
  sendText.mockClear();
  fake.reset({
    organizations: [{ id: ORG, name: "Proof Scoop", sms_from_number: NUMBER, timezone: "UTC" }],
    clients: [
      {
        id: CLIENT,
        organization_id: ORG,
        primary_email: "pat@example.test",
        primary_phone: "(313) 555-0142",
        sms_opt_out: false,
      },
    ],
    messages: [],
    properties: [],
    subscriptions: [],
    credit_ledger: [],
  });
  fake.onRpc("record_client_sms_consent", recordConsent);
});

describe.skipIf(!BIN)("a yes from a form never undoes a STOP", () => {
  it.each([
    ["a website box", "host_page" as const, "host_page"],
    ["the booking link's box", null, "booking"],
  ])("after STOP, a paid signup with a yes on %s stays opted out", async (_l, source, stored) => {
    await text("STOP");
    expect(client().sms_opt_out).toBe(true);
    await paidSignup(source);
    // The yes and its words are on file; the STOP still stands.
    expect(client()).toMatchObject({
      sms_opt_out: true,
      sms_consent_source: stored,
      sms_consent_text: WORDING,
    });
    expect(sendText).not.toHaveBeenCalled();
  });

  it.each(["host_page" as const, null])(
    "nor does a second client record for the same number (%s)",
    async (source) => {
      await text("STOP");
      await paidSignup(source, "somebody.else@example.test");
      const second = fake.tables.clients.find((c) => c.id !== CLIENT)!;
      expect(second).toMatchObject({ sms_opt_out: true, sms_consent_text: WORDING });
    },
  );

  it.each(["START", "UNSTOP"])("%s from the number turns every record back on", async (word) => {
    await text("STOP");
    await paidSignup("host_page", "somebody.else@example.test");
    await text(word);
    expect(fake.tables.clients.map((c) => c.sms_opt_out)).toEqual([false, false]);
  });

  it("records an ordinary yes when there was no STOP", async () => {
    await paidSignup("host_page");
    expect(client()).toMatchObject({ sms_opt_out: false, sms_consent_source: "host_page" });
  });

  it.each(["reply", "portal", "staff"])("'%s' still clears the opt-out", (source) => {
    client().sms_opt_out = true;
    recordConsent({ _client_id: CLIENT, _text: WORDING, _source: source });
    expect(client().sms_opt_out).toBe(false);
  });
});

describe("why texting is off", () => {
  const reading = (rows: Row[], error: unknown = null) => {
    const b: any = new Proxy(
      {},
      {
        get: (_t, p) =>
          p === "then" ? (res: (v: unknown) => unknown) => res({ data: rows, error }) : () => b,
      },
    );
    return { from: () => b };
  };
  const who = { id: CLIENT, organization_id: ORG, primary_phone: "(313) 555-0142" };
  const inbound = (body: string, over: Row = {}) => ({
    client_id: CLIENT,
    from_number: PHONE,
    body,
    ...over,
  });

  it("is a STOP when the latest keyword from them or their number was one", async () => {
    expect(await optedOutByStop(reading([inbound("Stop")]), who)).toBe(true);
    expect(await optedOutByStop(reading([inbound("STOP", { client_id: null })]), who)).toBe(true);
  });

  it("is not when there is none, they have since texted START, or the read fails", async () => {
    expect(await optedOutByStop(reading([]), who)).toBe(false);
    expect(await optedOutByStop(reading([inbound("START"), inbound("STOP")]), who)).toBe(false);
    const other = inbound("STOP", { client_id: null, from_number: "+19995550142" });
    expect(await optedOutByStop(reading([other]), who)).toBe(false);
    expect(await optedOutByStop(reading([inbound("STOP")], { message: "down" }), who)).toBe(false);
  });

  it("is what the client page says", () => {
    const panel = readFileSync(
      join(ROOT, "src/components/client-detail/TextingConsentPanel.tsx"),
      "utf8",
    );
    expect(panel).toMatch(/client\.opted_out_by_stop\s*\? "Opted out by STOP\./);
  });
});
