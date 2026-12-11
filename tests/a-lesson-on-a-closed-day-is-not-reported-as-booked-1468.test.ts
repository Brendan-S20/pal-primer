// #1468. A lesson booked on a blackout day or inside a client hold made a
// plan, generated no visit, and came back as booked: the dialog closed and
// nothing was on the schedule. Nothing generated is now the existing
// sentence, and the empty plan is removed, as a groom on no day is.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/authz.server", () => ({
  requirePermission: vi.fn(),
  resolveCaller: vi.fn(async () => ({ orgId: "org-a" })),
}));
vi.mock("@/lib/manual-invoice.server", () => ({ insertManualInvoice: vi.fn() }));

// The server's own client. A dispatcher's client cannot delete a plan (the
// subscriptions write policy is manage_pricing), so the empty plan must be
// removed with this one, and only that plan.
const admin = vi.hoisted(() => {
  const calls: Array<[string, ...unknown[]]> = [];
  const supabaseAdmin = {
    from(table: string) {
      const q: Record<string, unknown> = {};
      for (const m of ["delete", "eq"])
        q[m] = (...args: unknown[]) => {
          calls.push([`${table}.${m}`, ...args]);
          return q;
        };
      q.then = (res: (v: unknown) => unknown) =>
        Promise.resolve({ data: null, error: null }).then(res);
      return q;
    },
  };
  return { calls, supabaseAdmin };
});
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: admin.supabaseAdmin }));

import { bookTrainingSessions, type TrainingDb } from "@/lib/training-packages.server";

const PACK = "11111111-1111-4111-8111-111111111111";
const PROPERTY = "22222222-2222-4222-8222-222222222222";
const PLAN = "33333333-3333-4333-8333-333333333333";

type Call = [string, ...unknown[]];

function fake(generated: number) {
  const calls: Call[] = [];
  const rows: Record<string, unknown> = {
    client_packages: {
      id: PACK,
      client_id: "client-1",
      organization_id: "org-a",
      service_id: "svc-1",
      status: "active",
      sessions_count: 5,
      expires_on: null,
    },
    organizations: { timezone: "America/Chicago" },
    properties: { id: PROPERTY },
    visits: [],
    subscriptions: null,
  };
  const db = {
    from(table: string) {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in", "update", "delete", "maybeSingle", "single"])
        q[m] = (...args: unknown[]) => {
          calls.push([`${table}.${m}`, ...args]);
          return q;
        };
      q.then = (res: (v: unknown) => unknown) =>
        Promise.resolve({ data: rows[table], error: null }).then(res);
      return q;
    },
    rpc(name: string) {
      calls.push(["rpc", name]);
      const data =
        name === "can_write_org" ? true : name === "book_training_package_plan" ? PLAN : generated;
      return Promise.resolve({ data, error: null });
    },
  };
  return { db: db as unknown as TrainingDb, calls };
}

const oneLesson = {
  clientPackageId: PACK,
  propertyId: PROPERTY,
  startOn: "2090-03-04",
  weekday: 6,
};

describe("a lesson booked on a day nothing can be scheduled", () => {
  beforeEach(() => {
    admin.calls.length = 0;
  });

  it("says it was not added, and removes the empty plan", async () => {
    const { db, calls } = fake(0);
    await expect(bookTrainingSessions(db, "user-1", oneLesson, true)).rejects.toThrow(
      "The lesson was not added to the schedule. Check the package.",
    );
    // With the server's client, scoped to the plan this call made, in this
    // org, from this package. Not with the caller's, which a dispatcher's
    // policy turns into a delete of nothing.
    expect(admin.calls).toEqual([
      ["subscriptions.delete"],
      ["subscriptions.eq", "id", PLAN],
      ["subscriptions.eq", "organization_id", "org-a"],
      ["subscriptions.eq", "client_package_id", PACK],
    ]);
    expect(calls).not.toContainEqual(["subscriptions.delete"]);
  });

  it("a weekly series where every date fell that way says the same", async () => {
    const { db } = fake(0);
    await expect(bookTrainingSessions(db, "user-1", { ...oneLesson, count: 3 })).rejects.toThrow(
      "The lesson was not added to the schedule. Check the package.",
    );
  });

  it("a lesson that was scheduled is booked, and its plan stays", async () => {
    const { db, calls } = fake(1);
    await expect(bookTrainingSessions(db, "user-1", oneLesson, true)).resolves.toEqual({
      subscriptionId: PLAN,
      visitCount: 1,
    });
    expect(calls).not.toContainEqual(["subscriptions.delete"]);
    expect(admin.calls).toEqual([]);
  });
});
