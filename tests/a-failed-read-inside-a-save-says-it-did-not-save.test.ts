import { beforeEach, describe, expect, it, vi } from "vitest";

// A read inside a save that fails stops the save: nothing was written. These
// reads used to throw the database's text. Now they read like a refused save:
//   - the office reads "That didn't save. Try again in a minute." (en.ts);
//   - the portal reads its own fallback, "We couldn't finish that. …";
//   - the log gets the error code only;
//   - a read that finds nothing keeps its own sentence ("That client was not
//     found.", "That service is not offered").
// The sentences are spelled out here, not imported.

const OFFICE = "That didn't save. Try again in a minute.";
const PORTAL = "We couldn't finish that. Try again in a minute, or reply to any of our texts or emails.";
const RAW = "canceling statement due to statement timeout";
const FAILED = { message: RAW, code: "57014" };

type Resp = { data: unknown; error: { message: string; code?: string } | null; count?: number };
type Q = { table: string; op: string };
const state = vi.hoisted(() => ({
  respond: (() => undefined) as (q: { table: string; op: string }) => Resp | undefined,
}));

function makeDb() {
  return {
    from(table: string) {
      const q: Q = { table, op: "select" };
      const chain: Record<string, unknown> = {};
      for (const f of ["eq", "neq", "in", "is", "not", "order", "limit", "gt", "lte", "select"])
        chain[f] = () => chain;
      for (const op of ["insert", "update", "upsert", "delete"])
        chain[op] = () => ((q.op = op), chain);
      const settle = () => Promise.resolve(state.respond(q) ?? { data: null, error: null });
      chain.single = settle;
      chain.maybeSingle = settle;
      chain.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
        settle().then(res, rej);
      return chain;
    },
    rpc: async () => ({ data: null, error: null }),
  };
}

vi.mock("@/lib/manual-invoice.server", () => ({
  insertManualInvoice: async () => ({ invoiceId: "inv-1" }),
  checkInvoiceLinks: async () => {},
}));
vi.mock("@/lib/service-line-availability.server", () => ({
  loadServiceLineAvailability: async () => ({ bookable: ["training"], customerRequestable: [] }),
}));
vi.mock("@/lib/notify-center.server", () => ({ notifyRoles: async () => ({}) }));

/** A package sale whose `table` read fails (or finds nothing). */
function saleReads(table: string, outcome: Resp) {
  state.respond = (q) => {
    if (q.table === table && q.op === "select") return outcome;
    if (q.table === "clients") return { data: { id: "client-1" }, error: null };
    if (q.table === "dogs") return { data: null, error: null, count: 1 };
    if (q.table === "client_packages" && q.op === "select") return { data: null, error: null };
    if (q.table === "service_packages")
      return {
        data: { id: "pk-1", name: "Puppy", active: true, price_cents: 5000, services: { name: "Training" } },
        error: null,
      };
    if (q.table === "organizations") return { data: { service_lines: ["training"] }, error: null };
    return undefined;
  };
}

const sale = {
  clientId: "client-1",
  servicePackageId: "pk-1",
  dogId: null as string | null,
  requestId: "req-1",
  orgId: "org-1",
  userId: "user-1",
};

let logged: unknown[][] = [];
beforeEach(() => {
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void logged.push(a));
});
const loggedText = () => JSON.stringify(logged);

const portalBuy = async () => {
  const { buyPackageFromPortal } = await import("@/lib/training-portal.server");
  return buyPackageFromPortal(
    makeDb() as any,
    { clientId: "client-1", organizationId: "org-1" } as any,
    { servicePackageId: "pk-1", dogId: null, requestId: "req-1" } as any,
  ).catch((e: Error) => e);
};

describe("a package sale whose read fails", () => {
  for (const table of ["clients", "dogs", "client_packages", "service_packages"]) {
    it(`tells the office it did not save when the ${table} read fails, and logs the code only`, async () => {
      saleReads(table, { data: null, error: FAILED });
      const { createPackageSale } = await import("@/lib/training-packages.server");
      const err = await createPackageSale(makeDb() as any, sale).catch((e: Error) => e);
      expect((err as Error).message).toBe(OFFICE);
      expect(loggedText()).toContain("57014");
      expect(loggedText()).not.toContain("statement timeout");
    });
  }

  it("shows a portal customer the portal's own fallback when a read fails", async () => {
    saleReads("service_packages", { data: null, error: FAILED });
    const err = await portalBuy();
    expect((err as Error).message).toBe(PORTAL);
    expect(loggedText()).not.toContain("statement timeout");
  });

  it("keeps \"That client was not found.\" when the client read finds nothing", async () => {
    saleReads("clients", {
      data: null,
      error: { message: "JSON object requested, multiple (or no) rows returned", code: "PGRST116" },
    });
    const { createPackageSale } = await import("@/lib/training-packages.server");
    await expect(createPackageSale(makeDb() as any, sale)).rejects.toThrow("That client was not found.");
  });
});

/** A one-off booking whose `table` read fails. */
function oneOffReads(table: string, outcome: Resp) {
  state.respond = (q) => {
    if (q.table === table) return outcome;
    if (q.table === "clients")
      return {
        data: { id: "client-1", organization_id: "org-1", account_type: "residential", display_name: "A" },
        error: null,
      };
    if (q.table === "properties")
      return {
        data: { id: "prop-1", client_id: "client-1", zone_id: null, auto_zone_id: null, total_units: 1 },
        error: null,
      };
    if (q.table === "dogs") return { data: null, error: null, count: 1 };
    return undefined;
  };
}

const booking = (extra: Record<string, unknown> = {}) => ({
  orgId: "org-1",
  actorUserId: "user-1",
  clientId: "client-1",
  propertyId: "prop-1",
  scheduledOn: "2026-12-20",
  priceCents: 4000,
  ...extra,
});

describe("a one-off booking whose read fails", () => {
  for (const [table, extra] of [
    ["clients", {}],
    ["properties", {}],
    ["services", { priceCents: "service", serviceId: "svc-1" }],
  ] as const) {
    it(`tells the office it did not save when the ${table} read fails, and logs the code only`, async () => {
      oneOffReads(table, { data: null, error: FAILED });
      const { bookOneOffVisit } = await import("@/lib/one-off-visit.server");
      const err = await bookOneOffVisit(makeDb(), booking(extra) as any).catch((e: Error) => e);
      expect((err as Error).message).toBe(OFFICE);
      expect(loggedText()).toContain("57014");
      expect(loggedText()).not.toContain("statement timeout");
    });
  }

  it("keeps \"That service is not offered\" when the service read finds nothing", async () => {
    oneOffReads("services", { data: null, error: null });
    const { bookOneOffVisit } = await import("@/lib/one-off-visit.server");
    await expect(
      bookOneOffVisit(makeDb(), booking({ priceCents: "service", serviceId: "svc-1" }) as any),
    ).rejects.toThrow("That service is not offered");
  });
});
