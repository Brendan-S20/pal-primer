// A business's own website can show an "OK to text me" box above the embedded
// quote form and post the answer in. The answer is kept with the request: yes,
// no, or nothing at all. Driven through the shipped validator, the real
// /api/public/leads handler and the real recordSignupLead; only the database
// and the office notification are fake.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const ORG = "0f000000-0000-4000-8000-00000000c0de";

type Row = Record<string, any>;
const h = vi.hoisted(() => ({
  leads: [] as Row[],
  tables: [] as string[],
  columnsMissing: false,
}));

const missing = { code: "PGRST204", message: "Could not find the 'sms_consent' column of 'leads'" };
const refused = (row: Row) => h.columnsMissing && "sms_consent" in row;

const admin = {
  from(table: string): any {
    h.tables.push(table);
    if (table !== "leads") throw new Error(`unexpected table ${table}`);
    const b: any = {
      select: () => b,
      eq: () => b,
      gte: () => b,
      order: () => b,
      limit: () => b,
      maybeSingle: async () => ({ data: h.leads[0] ?? null, error: null }),
      insert: (row: Row) => ({
        select: () => ({
          single: async () => {
            if (refused(row)) return { data: null, error: missing };
            const created = { id: `lead-${h.leads.length + 1}`, ...row };
            h.leads.push(created);
            return { data: { id: created.id }, error: null };
          },
        }),
      }),
      update: (patch: Row) => ({
        eq: async (_c: string, id: string) => {
          if (refused(patch)) return { error: missing };
          Object.assign(
            h.leads.find((l) => l.id === id)!,
            patch,
          );
          return { error: null };
        },
      }),
    };
    return b;
  },
  rpc: async () => ({ data: "ok", error: null }),
};

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: admin }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: async (fn: string) =>
      fn === "public_get_org_for_lead_form"
        ? { data: [{ id: ORG }], error: null }
        : { data: null, error: null },
  }),
}));
vi.mock("@/lib/lead-notify.server", () => ({
  notifyOfficeOfNewLead: async () => {},
  notifyOfficeOfRepeatLead: async () => {},
}));

import {
  HOST_SMS_CONSENT_MESSAGE,
  hostConsentColumns,
  parseHostConsentMessage,
  type HostSmsConsent,
} from "@/lib/host-sms-consent";
import { handlePublicLeadPost } from "@/routes/api/public/leads";
import { recordSignupLead } from "@/lib/signup.functions";

const ORIGIN = "https://www.example-scoopers.test";
const WORDING = "Yes, text me about my quote. Reply STOP to opt out. Privacy · Terms";
const AT = "2026-12-01T15:04:05.000Z";
const message = (over: Row = {}) => ({
  type: HOST_SMS_CONSENT_MESSAGE,
  consent: true,
  at: AT,
  text: WORDING,
  page: `${ORIGIN}/quote`,
  ...over,
});
const answer = (over: Partial<HostSmsConsent> = {}): HostSmsConsent => ({
  consent: true,
  at: AT,
  text: WORDING,
  page: `${ORIGIN}/quote`,
  origin: ORIGIN,
  ...over,
});

describe("the message from the website", () => {
  it("is kept with the origin it came from", () => {
    expect(parseHostConsentMessage(message(), ORIGIN)).toEqual(answer());
    expect(parseHostConsentMessage(message({ consent: false, at: null }), ORIGIN)).toEqual(
      answer({ consent: false, at: null }),
    );
  });

  it.each([
    ["another type", { type: "houndstack:other" }],
    ["a string for yes", { consent: "true" }],
    ["no time key", { at: undefined }],
    ["an unreadable time", { at: "yesterday" }],
    ["a time in the future", { at: new Date(Date.now() + 3_600_000).toISOString() }],
    ["no wording", { text: "" }],
    ["wording over 600", { text: "x".repeat(601) }],
    ["a page that is not http", { page: "javascript:alert(1)" }],
    ["a page over 500", { page: `${ORIGIN}/${"x".repeat(500)}` }],
  ])("is ignored with %s", (_label, over) => {
    expect(parseHostConsentMessage(message(over), ORIGIN)).toBeNull();
  });

  it("takes 600 characters of wording, and refuses an opaque origin or non-object", () => {
    expect(parseHostConsentMessage(message({ text: "x".repeat(600) }), ORIGIN)).not.toBeNull();
    expect(parseHostConsentMessage(message(), "null")).toBeNull();
    expect(parseHostConsentMessage("houndstack:sms-consent", ORIGIN)).toBeNull();
  });

  it("counts a yes only with a number and a ticked box; a no needs neither", () => {
    expect(hostConsentColumns(answer(), "313-555-0142")?.sms_consent).toBe(true);
    expect(hostConsentColumns(answer(), "  ")).toBeNull();
    expect(hostConsentColumns(answer(), "x")).toBeNull();
    expect(hostConsentColumns(answer({ at: null }), "313-555-0142")).toBeNull();
    expect(hostConsentColumns(answer({ consent: false, at: null }), "")).toMatchObject({
      sms_consent: false,
      sms_consent_phone: null,
    });
  });
});

const post = async (over: Row, opts = { cors: {}, directoryOnly: false }) =>
  handlePublicLeadPost(
    new Request("https://app.test/api/public/leads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: "example-scoopers",
        name: "Pat Example",
        email: "pat@example.test",
        phone: "313-555-0142",
        elapsed_ms: 60_000,
        ...over,
      }),
    }),
    opts,
  );
const consentKeys = (row: Row) => Object.keys(row).filter((k) => k.startsWith("sms_consent"));

beforeEach(() => {
  h.leads = [];
  h.tables = [];
  h.columnsMissing = false;
});

describe("POST /api/public/leads", () => {
  it("stores a yes with its time, wording, page, origin, number and receipt time", async () => {
    expect((await post({ host_sms_consent: answer() })).status).toBe(201);
    expect(h.leads[0]).toMatchObject({
      sms_consent: true,
      sms_consent_at: AT,
      sms_consent_text: WORDING,
      sms_consent_page: `${ORIGIN}/quote`,
      sms_consent_origin: ORIGIN,
      sms_consent_phone: "313-555-0142",
      sms_consent_source: "host_page",
    });
    expect(Date.parse(h.leads[0].sms_consent_received_at)).toBeGreaterThan(Date.parse(AT));
    // A lead is not a client: no consent record, nothing else touched.
    expect(h.tables).not.toContain("sms_consent_records");
    expect(h.tables).not.toContain("clients");
  });

  it("stores a no as no", async () => {
    await post({ host_sms_consent: answer({ consent: false }) });
    expect(h.leads[0]).toMatchObject({ sms_consent: false, sms_consent_phone: null });
  });

  it("stores nothing when the website sent nothing", async () => {
    expect((await post({})).status).toBe(201);
    expect(consentKeys(h.leads[0])).toEqual([]);
  });

  it("stores no yes without a phone number", async () => {
    expect((await post({ phone: "", host_sms_consent: answer() })).status).toBe(201);
    expect(consentKeys(h.leads[0])).toEqual([]);
  });

  it("keeps the lead and drops an answer that does not validate", async () => {
    const bad = { ...answer(), page: "ftp://nope" };
    expect((await post({ host_sms_consent: bad })).status).toBe(201);
    expect(consentKeys(h.leads[0])).toEqual([]);
  });

  it("keeps the lead when the migration is not applied yet", async () => {
    h.columnsMissing = true;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await post({ host_sms_consent: answer() })).status).toBe(201);
    expect(h.leads).toHaveLength(1);
    expect(consentKeys(h.leads[0])).toEqual([]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("555-0142");
    log.mockRestore();
  });
});

describe("the start-service lead", () => {
  const lead = {
    orgId: ORG,
    name: "Pat Example",
    email: "pat@example.test",
    phone: "313-555-0142",
    location: "1 Main St",
    dogCount: 1,
    frequency: "weekly",
    message: "",
    source: "signup",
  };
  const record = (over: Row) => recordSignupLead(admin as any, { ...lead, ...over } as any);

  it("stores the answer, and a later one replaces it", async () => {
    await record({ hostConsent: answer() });
    expect(h.leads[0].sms_consent).toBe(true);
    await record({ hostConsent: answer({ consent: false }) });
    expect(h.leads).toHaveLength(1);
    expect(h.leads[0]).toMatchObject({ sms_consent: false, sms_consent_phone: null });
  });

  it("clears an earlier yes when the number is taken off", async () => {
    await record({ hostConsent: answer() });
    await record({ hostConsent: answer(), phone: "" });
    expect(h.leads[0].sms_consent).toBeNull();
    expect(h.leads[0].sms_consent_phone).toBeNull();
  });

  it("writes no consent keys without a website answer", async () => {
    await record({});
    await record({});
    expect(consentKeys(h.leads[0])).toEqual([]);
  });
});

describe("the rest of the start-service path", () => {
  it("hides the form's own box once the website has answered", () => {
    const flow = read("src/components/signup/SignupFlow.tsx");
    expect(flow).toContain("!hostConsent && formQ.data?.smsConsent");
    expect(flow).toContain("sms_opt_in: !hostConsent && smsOptIn");
  });

  it("records the client's consent as host_page and sends no confirmation text", () => {
    const hook = read("src/routes/api/public/hooks/stripe.ts");
    expect(hook).toContain('sr.sms_consent_source === "host_page" ? "host_page" : "booking"');
    expect(hook).toContain('else if (sr.sms_consent_source !== "host_page")');
  });

  it("lets the database record that source, and still not anonymously", () => {
    const sql = read(
      "supabase/migrations/20261207110000_a-website-box-answer-is-kept-with-the-request.sql",
    );
    expect(sql).toContain("_source IN ('portal', 'booking', 'host_page') AND auth.uid() IS NULL");
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.record_client_sms_consent.*anon/);
  });
});
