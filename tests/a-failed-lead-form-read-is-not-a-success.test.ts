// A lead form read that FAILS is not an empty answer (#1450, #1451, #1452).
//
// Driven through the shipped /api/public/leads handler. Only the edges are
// fake: the service-role client, the anon client and the office notification.
// A read that errors must answer the form's own "Something went wrong. Please
// try again." (the same 500 the insert failure sends) and write nothing; a
// read that succeeds empty still behaves as before.

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "0d000000-0000-4000-8000-000000001450";
const SVC = "0d000000-0000-4000-8000-0000000014a1";
const ADDON = "0d000000-0000-4000-8000-0000000014a2";
const SAID = "Something went wrong. Please try again.";

type Row = Record<string, any>;
const h = vi.hoisted(() => ({
  leads: [] as Row[],
  failing: new Set<string>(),
  notified: [] as Row[],
  logged: [] as unknown[][],
}));

function query(table: string, rows: () => Row[]) {
  const b: any = {
    select: () => b,
    eq: () => b,
    in: () => b,
    gte: () => b,
    order: () => b,
    limit: () => b,
    maybeSingle: async () =>
      h.failing.has(table)
        ? {
            data: null,
            error: {
              code: "57P01",
              message: `${table} down: key (email)=(rosa@example.test) failed`,
            },
          }
        : { data: rows()[0] ?? null, error: null },
    then: (res: any, rej: any) =>
      Promise.resolve(
        h.failing.has(table)
          ? {
              data: null,
              error: {
                code: "57P01",
                message: `${table} down: key (email)=(rosa@example.test) failed`,
              },
            }
          : { data: rows(), error: null },
      ).then(res, rej),
  };
  return b;
}

const admin = {
  from(table: string): any {
    if (table === "leads") {
      const b = query(table, () => h.leads);
      b.insert = (row: Row) => ({
        select: () => ({
          single: async () => {
            h.leads.push({ id: `lead-${h.leads.length + 1}`, ...row });
            return { data: { id: `lead-${h.leads.length}` }, error: null };
          },
        }),
      });
      return b;
    }
    if (table === "services")
      return query(table, () => [
        { id: SVC, name: "Dog walk", service_line: "dog_walking", price_unit: "visit" },
      ]);
    if (table === "addon_services")
      return query(table, () => [
        {
          id: ADDON,
          name: "Extra dog",
          service_line: "dog_walking",
          unit_price_cents: 500,
          active: true,
        },
      ]);
    if (table === "organizations") return query(table, () => [{ id: ORG, lead_form_config: null }]);
    if (table === "staff" || table === "zones") return query(table, () => []);
    if (table === "activity_log") return query(table, () => []);
    throw new Error(`unexpected table ${table}`);
  },
  rpc: async (fn: string) => {
    if (fn === "take_public_form_turn") return { data: "ok", error: null };
    if (fn === "directory_org_for_quote") return { data: ORG, error: null };
    if (fn === "service_line_availability")
      return {
        data: [
          { service_line: "pet_waste", bookable: true },
          { service_line: "dog_walking", bookable: true },
        ],
        error: null,
      };
    return { data: null, error: null };
  },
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
  notifyOfficeOfNewLead: async (n: Row) => {
    h.notified.push(n);
  },
  notifyOfficeOfRepeatLead: async () => {},
}));

async function post(body: Record<string, unknown>) {
  const mod = await import("@/routes/api/public/leads");
  const POST = (
    mod.Route as unknown as {
      options: { server: { handlers: { POST: (ctx: { request: Request }) => Promise<Response> } } };
    }
  ).options.server.handlers.POST;
  const res = await POST({
    request: new Request("https://app.houndstack.com/api/public/leads", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.50" },
      body: JSON.stringify(body),
    }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const BODY = {
  slug: "acme",
  name: "Rosa Delgado",
  email: "rosa@example.test",
  phone: "313-555-0100",
  location: "48201",
  dog_count: 2,
  message: "Hello",
  service_id: SVC,
  add_on_ids: [ADDON],
  website_url: "",
  elapsed_ms: 60_000,
};

beforeEach(() => {
  h.leads = [];
  h.failing = new Set();
  h.logged = [];
  h.notified = [];
  vi.spyOn(console, "error").mockImplementation((...a) => void h.logged.push(a));
});

describe("a failed read on the lead form", () => {
  it("answers the form's own 500 and writes nothing when the add-on read fails (#1452)", async () => {
    h.failing.add("addon_services");
    const r = await post(BODY);
    expect(r.status).toBe(500);
    expect(r.body.error).toBe(SAID);
    expect(h.leads).toEqual([]);
    expect(h.notified).toEqual([]);
  });

  it("answers the same 500 and writes nothing when the form settings read fails (#1450)", async () => {
    h.failing.add("organizations");
    const r = await post({ ...BODY, add_on_ids: [] });
    expect(r.status).toBe(500);
    expect(r.body.error).toBe(SAID);
    expect(h.leads).toEqual([]);
  });

  it("answers the same 500 and writes nothing when a directory repeat-ask read fails (#1451)", async () => {
    h.failing.add("leads");
    const { slug: _slug, ...rest } = BODY;
    const r = await post({
      ...rest,
      directory_slug: "acme-scoop",
      add_on_ids: [],
      service_id: null,
    });
    expect(r.status).toBe(500);
    expect(r.body.error).toBe(SAID);
    expect(h.leads).toEqual([]);
  });

  it("still records the lead when every read works", async () => {
    const r = await post(BODY);
    expect(r.status).toBe(201);
    expect(h.leads).toHaveLength(1);
    expect(h.leads[0].message).toContain("Extra dog");
  });

  it.each([
    ["addon_services", { ...BODY }],
    ["organizations", { ...BODY, add_on_ids: [] }],
    [
      "leads",
      { ...BODY, slug: undefined, directory_slug: "acme-scoop", add_on_ids: [], service_id: null },
    ],
  ])("logs only the error code, never an address, when %s fails", async (table, body) => {
    h.failing.add(table);
    const r = await post(body as Record<string, unknown>);
    expect(r.status).toBe(500);
    const logged = JSON.stringify(h.logged);
    expect(logged).toContain("57P01");
    expect(logged).not.toContain("@");
  });
});
