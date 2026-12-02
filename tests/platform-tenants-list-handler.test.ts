/* eslint-disable @typescript-eslint/no-explicit-any -- stand-in client, same as the other handler tests */
import { beforeEach, describe, expect, it, vi } from "vitest";

// #1129: the Tenants list shows last sign-in, plan status, trial end, seats and
// owner, read-only, behind the platform-admin check.

let context: { supabase: unknown; userId: string };
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (data: unknown): unknown => data;
    const builder: any = {
      middleware: () => builder,
      inputValidator: (v: typeof validate) => {
        validate = v;
        return builder;
      },
      handler:
        (handler: any) =>
        async ({ data }: { data?: unknown } = {}) =>
          handler({ data: validate(data), context }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/platform-metrics.server", () => ({ fetchPlatformSaasMetrics: vi.fn() }));

const h = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  touched: [] as string[],
  getUserById: vi.fn(),
  writes: 0,
}));

vi.mock("@/integrations/supabase/client.server", () => {
  const query = (table: string) => {
    h.touched.push(table);
    const q: any = {
      select: () => q,
      is: () => q,
      in: () => q,
      order: () => q,
      range: () => q,
      then: (res: any) => Promise.resolve({ data: h.tables[table] ?? [], error: null }).then(res),
    };
    for (const w of ["insert", "update", "delete", "upsert"])
      q[w] = () => {
        h.writes += 1;
        return q;
      };
    return q;
  };
  return {
    supabaseAdmin: {
      from: query,
      auth: {
        admin: {
          listUsers: async () => ({
            data: {
              users: [
                {
                  id: "u1",
                  email: "owner@acme.test",
                  last_sign_in_at: "2026-11-30T10:00:00Z",
                  user_metadata: { full_name: "Olive Owner" },
                },
                {
                  id: "u2",
                  email: "staff@acme.test",
                  last_sign_in_at: "2026-12-01T09:00:00Z",
                  phone: "+15550001111",
                },
              ],
            },
            error: null,
          }),
          getUserById: h.getUserById,
        },
      },
    },
  };
});

const { listPlatformTenants } = await import("@/lib/platform-overview.functions");

const as = (admin: boolean) => {
  context = { userId: "me", supabase: { rpc: async () => ({ data: admin, error: null }) } };
};

beforeEach(() => {
  h.touched = [];
  h.writes = 0;
  h.getUserById.mockReset();
  h.tables = {
    organizations: [
      {
        id: "o1",
        name: "Acme",
        billing_status: "active",
        plan_status: "trialing",
        trial_ends_at: "2026-12-10T00:00:00Z",
        active_seat_count: 3,
        is_comped: true,
        active_client_count: 7,
        stripe_customer_id: "cus_1",
        stripe_subscription_id: null,
        plan_id: null,
        created_at: "2026-11-01T00:00:00Z",
        suspended_at: null,
        grace_expires_at: null,
        deleted_at: null,
      },
    ],
    user_roles: [
      { id: "r1", user_id: "u1", role: "owner", organization_id: "o1" },
      { id: "r2", user_id: "u2", role: "dispatcher", organization_id: "o1" },
      { id: "r3", user_id: "u2", role: "dispatcher", organization_id: "other" },
    ],
  };
});

describe("listPlatformTenants", () => {
  it("rejects a signed-in non-admin before reading any data", async () => {
    as(false);
    await expect((listPlatformTenants as any)()).rejects.toThrow("Forbidden");
    expect(h.touched).toEqual([]);
  });

  it("returns the new columns for an admin, with the newest member sign-in", async () => {
    as(true);
    const { rows } = await (listPlatformTenants as any)();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      last_sign_in_at: "2026-12-01T09:00:00Z",
      plan_status: "trialing",
      trial_ends_at: "2026-12-10T00:00:00Z",
      seats: 3,
      is_comped: true,
      owner_name: "Olive Owner",
      owner_email: "owner@acme.test",
      users_count: 2,
    });
    expect(rows[0]).not.toHaveProperty("last_activity_at");
  });

  it("is read-only, skips payments, never loops getUserById, and leaks no phone", async () => {
    as(true);
    const { rows } = await (listPlatformTenants as any)();
    expect(h.writes).toBe(0);
    expect(h.touched).not.toContain("payments");
    expect(h.getUserById).not.toHaveBeenCalled();
    expect(JSON.stringify(rows)).not.toContain("5550001111");
  });
});
