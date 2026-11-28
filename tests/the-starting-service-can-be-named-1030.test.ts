// The starting service can be named, and renaming it moves nothing (#1030).
//
// Pricing found the seeded pet-waste service by the name "Pet waste removal":
// the standard price (#860), the visit form's default, and setup's price step.
// So setup could not offer to name it. It is now marked with
// services.is_starter (20261128120000), found by that mark, and written by id.
// The database half is tests/sql/a-renamed-starting-service-stays-the-default
// .proof.sql.

/* eslint-disable @typescript-eslint/no-explicit-any -- chainable fakes of the Supabase and TanStack builders */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defaultPetWasteService } from "@/lib/standard-price";
import { defaultServiceId } from "@/lib/visit-service";

type Row = Record<string, any>;
const ORG = "org-a";
const STARTER = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";
const state = vi.hoisted(() => ({ services: [] as Row[], updateError: null as any }));

function chain() {
  const where: Array<(r: Row) => boolean> = [];
  let values: Row | null = null;
  const run = () => {
    const hit = state.services.filter((r) => where.every((w) => w(r)));
    if (!values) return { data: hit.map((r) => ({ ...r })), error: null };
    if (state.updateError) return { data: null, error: state.updateError };
    hit.forEach((r) => Object.assign(r, values));
    return { data: hit.map((r) => ({ id: r.id })), error: null };
  };
  const api: any = {
    select: () => api,
    eq: (k: string, v: unknown) => (where.push((r) => r[k] === v), api),
    is: (k: string, v: unknown) => (where.push((r) => (r[k] ?? null) === v), api),
    update: (v: Row) => ((values = v), api),
    maybeSingle: async () => ({ data: run().data?.[0] ?? null, error: null }),
    then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
  };
  return api;
}
const db = {
  from: (t: string) => {
    if (t === "services") return chain();
    if (t === "organizations") {
      const answer = async () => ({
        data: { std_base_price_cents: null, std_per_dog_addl_cents: null },
        error: null,
      });
      const org: any = { select: () => org, eq: () => org, maybeSingle: answer, single: answer };
      return org;
    }
    throw new Error(`unexpected table ${t}`);
  },
  rpc: async () => ({ data: null, error: null }),
};

vi.mock("@tanstack/react-start", () => ({
  createServerOnlyFn: (fn: unknown) => fn,
  createServerFn: () => {
    let validate: (d: unknown) => unknown = (d) => d;
    const b: any = {
      middleware: () => b,
      inputValidator: (v: (d: unknown) => unknown) => ((validate = v), b),
      handler:
        (h: (ctx: { data: unknown; context: unknown }) => unknown) =>
        async (opts: { data?: unknown } = {}) =>
          h({ data: validate(opts.data), context: { supabase: db, userId: "owner-1" } }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/authz.server", () => ({
  requirePermission: async () => ({ orgId: ORG, role: "owner" }),
  resolveCaller: async () => ({ orgId: ORG, role: "owner" }),
}));

const petWaste = (id: string, name: string, over: Row = {}): Row => ({
  id,
  organization_id: ORG,
  service_line: "pet_waste",
  name,
  active: true,
  price_unit: "visit",
  base_price_cents: null,
  extra_pet_cents: 0,
  ...over,
});
// The starter, renamed, beside a service that sorts first and one that has
// since taken the seed's old name.
const renamed = () => [
  petWaste("a", "Aardvark scoop"),
  petWaste("b", "Pet waste removal"),
  petWaste(STARTER, "Zebra scoop", { is_starter: true }),
];

beforeEach(() => {
  state.updateError = null;
  state.services = [];
});

describe("which service is the default follows the mark, not the name", () => {
  it("the standard price is the renamed starter's", () => {
    expect(defaultPetWasteService(renamed() as any)?.id).toBe(STARTER);
  });

  it("the visit form opens on it too", () => {
    expect(defaultServiceId(renamed() as any)).toBe(STARTER);
  });

  it("without the column, the seeded name still decides", () => {
    const rows = [petWaste("a", "Aardvark scoop"), petWaste("b", "Pet waste removal")];
    expect(defaultPetWasteService(rows as any)?.id).toBe("b");
    expect(defaultServiceId(rows as any)).toBe("b");
  });
});

describe("setup's price lands on the starter, by id", () => {
  const adopt = async () => {
    const { adoptSetupAreaPrice } = await import("@/lib/setup-price.functions");
    return (adoptSetupAreaPrice as any)({ data: { basePriceCents: 2500, perDogAddlCents: 300 } });
  };
  const row = (id: string) => state.services.find((r) => r.id === id)!;

  it("a renamed starter is priced, and no other service is", async () => {
    state.services = renamed();
    await expect(adopt()).resolves.toMatchObject({ servicePriced: true });
    expect(row(STARTER)).toMatchObject({ base_price_cents: 2500, extra_pet_cents: 300 });
    expect(row("a").base_price_cents).toBeNull();
    expect(row("b").base_price_cents).toBeNull();
  });

  it("a price it already has is left alone", async () => {
    state.services = [petWaste(STARTER, "Zebra scoop", { is_starter: true, base_price_cents: 9 })];
    await expect(adopt()).resolves.toMatchObject({ servicePriced: false });
    expect(row(STARTER).base_price_cents).toBe(9);
  });
});

describe("setup names the starter", () => {
  const read = async () => {
    const { getSetupStarterService } = await import("@/lib/setup-price.functions");
    return (getSetupStarterService as any)();
  };
  const rename = async (data: Row) => {
    const { renameSetupStarterService } = await import("@/lib/setup-price.functions");
    return (renameSetupStarterService as any)({ data });
  };

  it("offers the marked service under its present name", async () => {
    state.services = renamed();
    await expect(read()).resolves.toEqual({ starter: { id: STARTER, name: "Zebra scoop" } });
  });

  it("offers nothing where no service is marked (before the migration)", async () => {
    state.services = [petWaste(STARTER, "Pet waste removal")];
    await expect(read()).resolves.toEqual({ starter: null });
  });

  it("renames that one row, trimmed", async () => {
    state.services = [
      petWaste(STARTER, "Pet waste removal", { is_starter: true }),
      petWaste(OTHER, "Deep clean"),
    ];
    await rename({ serviceId: STARTER, name: "  Yard cleanup  " });
    expect(state.services.map((r) => r.name)).toEqual(["Yard cleanup", "Deep clean"]);
  });

  it("will not rename a service that is not the starter, or another business's", async () => {
    state.services = [
      petWaste(OTHER, "Deep clean"),
      petWaste(STARTER, "Theirs", { is_starter: true, organization_id: "org-b" }),
    ];
    for (const serviceId of [OTHER, STARTER]) {
      await expect(rename({ serviceId, name: "Mine now" })).rejects.toThrow(/was not saved/);
    }
    expect(state.services.map((r) => r.name)).toEqual(["Deep clean", "Theirs"]);
  });

  it("refuses a blank or over-long name, and an id that is not one", async () => {
    state.services = [petWaste(STARTER, "Pet waste removal", { is_starter: true })];
    await expect(rename({ serviceId: STARTER, name: "   " })).rejects.toThrow();
    await expect(rename({ serviceId: STARTER, name: "x".repeat(500) })).rejects.toThrow();
    await expect(rename({ serviceId: "1 or 1=1", name: "Fine" })).rejects.toThrow();
    expect(state.services[0].name).toBe("Pet waste removal");
  });

  it("a name already in use is said in plain words", async () => {
    state.services = [petWaste(STARTER, "Pet waste removal", { is_starter: true })];
    state.updateError = {
      code: "23505",
      message: "duplicate key value violates unique constraint",
    };
    await expect(rename({ serviceId: STARTER, name: "Deep clean" })).rejects.toThrow(
      /already have a service with that name/,
    );
  });

  it("the price step has the field, and saves the name before the price", () => {
    const setup = readFileSync(
      join(import.meta.dirname, "..", "src/routes/_authenticated/setup.tsx"),
      "utf8",
    );
    expect(setup).toContain("Name of your starting service (optional)");
    const renameAt = setup.indexOf("await renameFn(");
    const priceAt = setup.indexOf("await adoptFn(");
    expect(renameAt).toBeGreaterThan(0);
    expect(priceAt).toBeGreaterThan(renameAt);
  });
});
