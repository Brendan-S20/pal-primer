// An account holder can take back text consent in Settings (#1218).
//
// The server functions run with the real permission check against an in-memory
// database of two businesses; sendTwilioSms runs against a stubbed fetch, so
// nothing is ever sent.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;
const state = vi.hoisted(() => ({
  userId: "owner-a",
  tables: {} as Record<string, Record<string, any>[]>,
  failing: "" as string,
}));

function query(table: string) {
  const filters: [string, unknown][] = [];
  let patch: Row | null = null;
  const matches = () => state.tables[table].filter((r) => filters.every(([k, v]) => r[k] === v));
  const run = () => {
    if (state.failing === table) return { data: null, error: { message: `${table} is down` } };
    const rows = matches();
    if (patch) rows.forEach((r) => Object.assign(r, patch));
    return { data: rows.map((r) => ({ ...r })), error: null };
  };
  const write = (row: Row, key?: string[]) => {
    if (state.failing === table) return { error: { message: `${table} is down` } };
    const old = key && state.tables[table].find((r) => key.every((k) => r[k] === row[k]));
    if (old) Object.assign(old, row);
    else state.tables[table].push({ ...row });
    return { error: null };
  };
  const api: any = {
    select: () => api,
    eq: (k: string, v: unknown) => (filters.push([k, v]), api),
    order: () => api,
    limit: () => api,
    update: (p: Row) => ((patch = p), api),
    insert: async (row: Row) => write(row),
    upsert: async (row: Row, o: { onConflict: string }) => write(row, o.onConflict.split(",")),
    maybeSingle: async () => {
      const r = run();
      return { data: r.data?.[0] ?? null, error: r.error };
    },
    then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
  };
  return api;
}

const db = { from: query, rpc: async () => ({ data: [], error: null }) };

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
          h({ data: validate(opts.data), context: { supabase: db, userId: state.userId } }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: db }));

import { getAccountTextConsent, withdrawSmsConsent } from "@/lib/account-texts.functions";
import { recordSmsConsent } from "@/lib/org.functions";
import { sendTwilioSms } from "@/lib/twilio.server";

const AGREED = "2026-11-01T12:00:00.000Z";
const org = (id: string, phone: string): Row => ({
  id,
  sms_consent_at: AGREED,
  sms_consent_phone: phone,
  sms_consent_text: "I agree to receive text messages.",
});
const orgRow = (id: string) => state.tables.organizations.find((o) => o.id === id)!;

const fetchMock = vi.fn();
const text = (orgId: string, to: string) =>
  sendTwilioSms({
    to,
    body: "code",
    from: "+15550002222",
    credentials: { mode: "gateway", purpose: "account_holder", orgId },
  });

beforeEach(() => {
  state.userId = "owner-a";
  state.failing = "";
  state.tables = {
    organizations: [org("org-a", "(313) 555-0100"), org("org-b", "(313) 555-0199")],
    user_roles: [
      { user_id: "owner-a", organization_id: "org-a", role: "owner" },
      { user_id: "tech-a", organization_id: "org-a", role: "tech" },
      { user_id: "dispatch-a", organization_id: "org-a", role: "dispatcher" },
    ],
    role_permission_overrides: [],
    sms_consent_records: [],
    platform_admin_audit: [],
    staff: [],
  };
  fetchMock.mockReset();
  fetchMock.mockImplementation(
    async () => new Response(JSON.stringify({ sid: "SM1", status: "queued" }), { status: 201 }),
  );
  vi.stubGlobal("fetch", fetchMock);
  process.env.LOVABLE_API_KEY = "lov-key";
  process.env.TWILIO_API_KEY = "conn-key";
});
afterEach(() => vi.unstubAllGlobals());

describe("withdrawing account text consent", () => {
  it("clears the owner's consent and records what was agreed and when it was taken back", async () => {
    await expect(withdrawSmsConsent()).resolves.toEqual({ withdrawn: true });

    expect(orgRow("org-a")).toMatchObject({
      sms_consent_at: null,
      sms_consent_phone: null,
      sms_consent_text: null,
    });
    const [record] = state.tables.sms_consent_records;
    expect(record).toMatchObject({
      organization_id: "org-a",
      subject: "account_holder",
      phone: "(313) 555-0100",
      consent_at: AGREED,
      source: "organizations:withdrawn",
    });
    expect(Date.parse(record.archived_at)).toBeGreaterThan(Date.parse(AGREED));
    expect(state.tables.platform_admin_audit[0]).toMatchObject({
      actor_user_id: "owner-a",
      action: "sms_consent_withdrawn",
      after_json: { consent_at: AGREED, withdrawn_at: record.archived_at },
    });
    await expect(getAccountTextConsent()).resolves.toEqual({
      phone: null,
      consentedAt: null,
      withdrawnAt: record.archived_at,
    });
  });

  it.each(["tech-a", "dispatch-a"])("refuses %s and changes nothing", async (who) => {
    state.userId = who;
    await expect(withdrawSmsConsent()).rejects.toThrow();
    await expect(getAccountTextConsent()).rejects.toThrow();
    expect(orgRow("org-a").sms_consent_at).toBe(AGREED);
    expect(state.tables.sms_consent_records).toHaveLength(0);
  });

  it("cannot be aimed at another business", async () => {
    // The function takes no input, so a smuggled id is not read.
    await (withdrawSmsConsent as any)({ data: { orgId: "org-b", organizationId: "org-b" } });
    expect(orgRow("org-b").sms_consent_at).toBe(AGREED);
    expect(orgRow("org-a").sms_consent_at).toBeNull();
  });

  it("does nothing the second time", async () => {
    await withdrawSmsConsent();
    await expect(withdrawSmsConsent()).resolves.toEqual({ withdrawn: false });
    expect(state.tables.sms_consent_records).toHaveLength(1);
    expect(state.tables.platform_admin_audit).toHaveLength(1);
  });

  it.each(["sms_consent_records", "platform_admin_audit"])(
    "keeps the consent, and says so, when %s cannot be written",
    async (table) => {
      state.failing = table;
      await expect(withdrawSmsConsent()).rejects.toThrow(/is down/);
      expect(orgRow("org-a").sms_consent_at).toBe(AGREED);
    },
  );
});

describe("the account text send path", () => {
  it("sends to the consented number before withdrawal and refuses it after", async () => {
    await text("org-a", "+13135550100");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await withdrawSmsConsent();
    await expect(text("org-a", "+13135550100")).rejects.toThrow(/No texting consent/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses a number the consent does not cover, including another business's", async () => {
    await expect(text("org-a", "+13135550199")).rejects.toThrow(/No texting consent/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses when consent cannot be read", async () => {
    state.failing = "organizations";
    await expect(text("org-a", "+13135550100")).rejects.toThrow(/That didn't save/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends again after consent is given again through the existing path", async () => {
    await withdrawSmsConsent();
    await recordSmsConsent({
      data: { phone: "313-555-0101", consentText: "I agree to receive text messages." },
    });
    await text("org-a", "+13135550101");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(getAccountTextConsent()).resolves.toMatchObject({ phone: "313-555-0101" });
  });
});
