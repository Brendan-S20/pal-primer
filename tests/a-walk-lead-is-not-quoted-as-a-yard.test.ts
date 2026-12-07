// #1224: "Send a quote" on a walk or sitting lead filled in the yard cleanup
// price. getQuotePricing's handler runs here against an in-memory database,
// and its answer goes through the editor's own prefill.

import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start", () => ({
  useServerFn: (f: unknown) => f,
  createServerFn: () => {
    const chain = {
      middleware: () => chain,
      inputValidator: () => chain,
      handler: (fn: unknown) => fn,
    };
    return chain;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/authz.server", () => ({ requirePermission: async () => ({ orgId: "org-1" }) }));
vi.mock("@/lib/clients.functions", () => ({ searchClients: vi.fn() }));
vi.mock("@/lib/quotes.functions", () => ({ saveQuoteDraft: vi.fn(), sendQuote: vi.fn() }));
vi.mock("@/lib/first-cleanup.functions", () => ({ getFirstCleanupPricing: vi.fn() }));

import { getQuotePricing } from "@/lib/quote-pricing.functions";
import { leadServiceBlankNote, pricingChoices } from "@/lib/quote-pricing";
import {
  blankEditorLine,
  isBlankLine,
  pricingSubjectIds,
  prefillServiceLine,
  type QuoteEditorValues,
} from "@/components/quotes/QuoteEditor";

type Row = Record<string, unknown>;

function fakeDb(tables: Record<string, Row[]>) {
  return {
    from(table: string) {
      let rows = tables[table] ?? [];
      const q: any = {
        select: () => q,
        order: () => q,
        limit: () => q,
        is: () => q,
        eq: (col: string, val: unknown) => {
          rows = rows.filter((r) => r[col] === val);
          return q;
        },
        single: async () => ({ data: rows[0] ?? null, error: null }),
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (ok: (v: unknown) => unknown) =>
          Promise.resolve({ data: rows, count: rows.length, error: null }).then(ok),
      };
      return q;
    },
  };
}

const service = (id: string, line: string, name: string, extra: Row = {}): Row => ({
  id,
  organization_id: "org-1",
  service_line: line,
  name,
  price_unit: "visit",
  base_price_cents: null,
  extra_pet_cents: 0,
  default_duration_min: 30,
  active: true,
  ...extra,
});

const SERVICES = [
  service("yard", "pet_waste", "Pet waste removal", {
    base_price_cents: 2500,
    extra_pet_cents: 500,
  }),
  service("walk", "dog_walking", "30-minute walk", {
    base_price_cents: 2000,
    extra_pet_cents: 300,
  }),
  service("walk-unpriced", "dog_walking", "60-minute walk"),
  service("walk-off", "dog_walking", "Old walk", { base_price_cents: 900, active: false }),
  service("walk-hourly", "dog_walking", "Hike", {
    price_unit: "hour",
    base_price_cents: 4000,
    default_duration_min: 45,
  }),
  service("sit", "pet_sitting", "Overnight stay", {
    price_unit: "night",
    base_price_cents: 6000,
    default_duration_min: null,
  }),
  service("other-org", "dog_walking", "Someone else's walk", {
    organization_id: "org-2",
    base_price_cents: 9999,
  }),
];

async function quoteFor(
  lead: { service_id?: string | null; location?: string; dog_count?: number },
  opts: { lines?: string[]; clientId?: string } = {},
) {
  const db = fakeDb({
    zones: [
      {
        id: "z1",
        organization_id: "org-1",
        name: "Central Austin",
        zip_codes: ["78701"],
        geo_match_mode: "zip",
        base_price_cents: 2800,
        per_dog_addl_cents: 600,
        pricing_mode: "flat",
      },
    ],
    organizations: [
      {
        id: "org-1",
        frequency_multipliers: {},
        service_lines: opts.lines ?? ["pet_waste", "dog_walking", "pet_sitting"],
      },
    ],
    services: SERVICES,
    leads: [{ id: "lead-1", organization_id: "org-1", location: "78701", dog_count: 1, ...lead }],
    clients: [{ id: "client-1", organization_id: "org-1", account_type: "residential" }],
    properties: [
      { id: "p1", organization_id: "org-1", client_id: "client-1", postal_code: "78701" },
    ],
  });
  const pricing = await (getQuotePricing as any)({
    data: { leadId: "lead-1", clientId: opts.clientId ?? null },
    context: { supabase: db, userId: "user-1" },
  });
  const values = {
    mode: "prospect",
    clientId: "",
    leadId: "lead-1",
    lines: [blankEditorLine(true)],
  } as QuoteEditorValues;
  const line = prefillServiceLine(values, pricing).lines[0];
  const choices = pricingChoices(pricing.zones, pricing.standard, pricing.subject);
  return { pricing, line, choices };
}

describe("a yard cleanup lead is priced as before", () => {
  it("from the zone its ZIP is on, per extra dog", async () => {
    const { line } = await quoteFor({ service_id: "yard", dog_count: 2 });
    expect(line.price).toBe("34.00");
    expect(line.pricedFrom?.note).toBe("Priced from Central Austin");
  });

  it("from the standard yard price when no zone has the ZIP", async () => {
    const { line } = await quoteFor({ service_id: "yard", location: "10001" });
    expect(line.price).toBe("25.00");
  });

  it("also when it named no service and the business runs yard cleanup", async () => {
    const { line } = await quoteFor({ service_id: null });
    expect(line.price).toBe("28.00");
  });
});

describe("any other lead gets its own service's price, or none", () => {
  it("a walk with a price", async () => {
    const { line, choices } = await quoteFor({ service_id: "walk", dog_count: 2 });
    expect(line).toMatchObject({ description: "30-minute walk", price: "23.00", recurring: true });
    expect(choices.map((c) => c.label)).toEqual([
      "30-minute walk",
      "Central Austin (yard cleanup)",
      "Standard pricing (yard cleanup)",
    ]);
  });

  it("a walk with no price stays blank and says why", async () => {
    const { line, pricing } = await quoteFor({ service_id: "walk-unpriced" });
    expect(isBlankLine(line)).toBe(true);
    expect(leadServiceBlankNote(pricing.subject)).toContain("60-minute walk has no price");
  });

  it("a sitting lead is priced per night, as a one-time line", async () => {
    const { line } = await quoteFor({ service_id: "sit" });
    expect(line).toMatchObject({
      description: "Overnight stay, per night",
      price: "60.00",
      quantity: "1",
      recurring: false,
    });
  });

  it("an hourly service is priced for its usual length", async () => {
    const { line } = await quoteFor({ service_id: "walk-hourly" });
    expect(line.price).toBe("30.00");
  });

  it("never uses a turned-off service's price or another business's", async () => {
    for (const service_id of ["walk-off", "other-org"]) {
      const { line } = await quoteFor({ service_id });
      expect(isBlankLine(line), service_id).toBe(true);
    }
  });

  it("offers no yard price to a business that does not run yard cleanup", async () => {
    for (const service_id of ["walk-unpriced", null]) {
      const { line, choices } = await quoteFor({ service_id }, { lines: ["dog_walking"] });
      expect(isBlankLine(line)).toBe(true);
      expect(choices).toEqual([]);
    }
  });

  it("holds when the lead is quoted as the client with its email", async () => {
    const { line } = await quoteFor({ service_id: "walk" }, { clientId: "client-1" });
    expect(line.price).toBe("20.00");
    expect(pricingSubjectIds({ mode: "client", clientId: "client-1", leadId: "lead-1" })).toEqual({
      clientId: "client-1",
      leadId: "lead-1",
    });
  });

  it("takes back an untouched per-night line when there is nothing to price", async () => {
    const sit = await quoteFor({ service_id: "sit" });
    const none = await quoteFor({ service_id: "walk-unpriced" });
    const values = { lines: [sit.line] } as QuoteEditorValues;
    const lines = prefillServiceLine(values, none.pricing).lines;
    expect(lines).toHaveLength(1);
    expect(isBlankLine(lines[0])).toBe(true);
  });
});
