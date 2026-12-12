import { beforeEach, describe, expect, it, vi } from "vitest";

// Two helpers that the office and the portal share used to throw the
// database's own text when their write was refused: a training package sale
// (createPackageSale) and a one-off booking (bookOneOffVisit). A portal
// customer buying a package read a constraint message in a toast. Now:
//   - the office reads "That didn't save. Try again in a minute.", already in en.ts;
//   - the portal reads its own fallback, "We couldn't finish that. …";
//   - the log gets the error code only;
//   - a sentence the product says on purpose (a duplicate sale, or a
//     trigger's own "Choose a dog belonging to this client.") is kept.
// The sentences are spelled out here, not imported, so this file fails on a
// tree that does not have them.

const OFFICE = "That didn't save. Try again in a minute.";
const PORTAL = "We couldn't finish that. Try again in a minute, or reply to any of our texts or emails.";
const RAW = 'new row for relation "client_packages" violates check constraint "client_packages_ck"';
const RAW_SUB = 'new row for relation "subscriptions" violates check constraint "subscriptions_ck"';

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

/** A sale that gets as far as the package insert, which the database refuses. */
function saleRefused(opts: { cleanupFails?: boolean; code?: string; message?: string } = {}) {
  state.respond = (q) => {
    if (q.table === "clients") return { data: { id: "client-1", display_name: "A" }, error: null };
    if (q.table === "client_packages" && q.op === "select") return { data: null, error: null };
    if (q.table === "service_packages")
      return {
        data: { id: "pk-1", name: "Puppy", active: true, price_cents: 5000, services: { name: "Training" } },
        error: null,
      };
    if (q.table === "client_packages" && q.op === "insert")
      return { data: null, error: { message: opts.message ?? RAW, code: opts.code ?? "23514" } };
    if (q.table === "invoices" && q.op === "delete")
      return opts.cleanupFails
        ? { data: null, error: { message: 'permission denied for table "invoices"', code: "42501" } }
        : { data: null, error: null };
    if (q.table === "organizations") return { data: { service_lines: ["training"] }, error: null };
    return undefined;
  };
}

const sale = {
  clientId: "client-1",
  servicePackageId: "pk-1",
  dogId: "dog-1",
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

describe("a training package sale the database refuses", () => {
  it("tells the office it did not save, and logs the code only", async () => {
    saleRefused();
    const { createPackageSale } = await import("@/lib/training-packages.server");
    const err = await createPackageSale(makeDb() as any, sale).catch((e: Error) => e);
    expect((err as Error).message).toBe(OFFICE);
    expect(loggedText()).toContain("23514");
    expect(loggedText()).not.toContain("violates");
  });

  it("says the same when the invoice cleanup fails too, without either database text", async () => {
    saleRefused({ cleanupFails: true });
    const { createPackageSale } = await import("@/lib/training-packages.server");
    const err = await createPackageSale(makeDb() as any, sale).catch((e: Error) => e);
    expect((err as Error).message).toBe(OFFICE);
    expect((err as Error).message).not.toMatch(/violates|permission denied/);
    expect(loggedText()).not.toMatch(/violates|permission denied/);
    expect(loggedText()).toContain("42501");
  });

  it("keeps its own sentence for a sale already submitted", async () => {
    saleRefused({ code: "23505" });
    const { createPackageSale } = await import("@/lib/training-packages.server");
    await expect(createPackageSale(makeDb() as any, sale)).rejects.toThrow(
      "This package sale was already submitted. Refresh the packages.",
    );
  });

  it("shows a portal customer the portal's own fallback, not the office's line", async () => {
    saleRefused();
    const { buyPackageFromPortal } = await import("@/lib/training-portal.server");
    const err = await buyPackageFromPortal(
      makeDb() as any,
      { clientId: "client-1", organizationId: "org-1" } as any,
      { servicePackageId: "pk-1", dogId: "dog-1", requestId: "req-1" },
    ).catch((e: Error) => e);
    expect((err as Error).message).toBe(PORTAL);
    expect(loggedText()).not.toContain("violates");
  });

  it("still shows a portal customer the product's own refusal as it is", async () => {
    saleRefused({ code: "23505" });
    const { buyPackageFromPortal } = await import("@/lib/training-portal.server");
    await expect(
      buyPackageFromPortal(
        makeDb() as any,
        { clientId: "client-1", organizationId: "org-1" } as any,
        { servicePackageId: "pk-1", dogId: "dog-1", requestId: "req-1" },
      ),
    ).rejects.toThrow("This package sale was already submitted. Refresh the packages.");
  });
});

describe("a trigger's own sentence on the same insert", () => {
  const OWN = "Choose a dog belonging to this client.";

  it("still reaches the office as it is", async () => {
    saleRefused({ message: OWN });
    const { createPackageSale } = await import("@/lib/training-packages.server");
    await expect(createPackageSale(makeDb() as any, sale)).rejects.toThrow(OWN);
  });

  it("still reaches a portal customer as it is", async () => {
    saleRefused({ message: OWN });
    const { buyPackageFromPortal } = await import("@/lib/training-portal.server");
    await expect(
      buyPackageFromPortal(
        makeDb() as any,
        { clientId: "client-1", organizationId: "org-1" } as any,
        { servicePackageId: "pk-1", dogId: "dog-1", requestId: "req-1" },
      ),
    ).rejects.toThrow(OWN);
  });
});

describe("a one-off booking whose service the database refuses", () => {
  it("tells the office it did not save, and logs the code only", async () => {
    state.respond = (q) => {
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
      if (q.table === "subscriptions" && q.op === "insert")
        return { data: null, error: { message: RAW_SUB, code: "23514" } };
      return undefined;
    };
    const { bookOneOffVisit } = await import("@/lib/one-off-visit.server");
    const err = await bookOneOffVisit(makeDb(), {
      orgId: "org-1",
      actorUserId: "user-1",
      clientId: "client-1",
      propertyId: "prop-1",
      scheduledOn: "2026-12-20",
      priceCents: 4000,
    } as any).catch((e: Error) => e);
    expect((err as Error).message).toBe(OFFICE);
    expect(loggedText()).toContain("23514");
    expect(loggedText()).not.toContain("violates");
  });
});

describe("the sentences are ones the product already says", () => {
  it("the office line is en.ts's, word for word", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/lib/i18n/locales/en.ts", "utf8")).toContain(`"${OFFICE}"`);
    expect(readFileSync("src/lib/portal-error.ts", "utf8")).toContain(
      "\"We couldn't finish that. Try again in a minute, or reply to any of our texts or emails.\"",
    );
  });
});
