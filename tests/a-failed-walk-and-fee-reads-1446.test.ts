/* eslint-disable @typescript-eslint/no-explicit-any */
// Walk reports and change fees (#1446, #1447): a failed read is not an empty
// list, "charging is off" or "no saved card".

import { beforeEach, describe, expect, it, vi } from "vitest";

const DB_ERROR = { message: "canceling statement due to statement timeout" };
const h = vi.hoisted(() => ({ fail: null as null | "org" | "done" | "upcoming" }));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (d: any) => d;
    const b: any = {
      middleware: () => b,
      inputValidator: (v: any) => ((validate = v), b),
      handler:
        (fn: any) =>
        async (opts: any = {}) =>
          fn({ data: validate(opts.data) }),
    };
    return b;
  },
}));
vi.mock("@/lib/portal-auth.server", () => ({
  requirePortalSession: async () => ({ clientId: "c-1", organizationId: "o-1", preview: false }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from(table: string) {
      let cols = "";
      let status: unknown;
      const q: any = {
        select: (c: string) => ((cols = c), q),
        eq: () => q,
        in: (_c: string, v: unknown) => ((status = v), q),
        order: () => q,
        limit: async () => {
          if (table !== "visits") return { data: [], error: null };
          const upcoming = Array.isArray(status);
          const bad = (upcoming && h.fail === "upcoming") || (!upcoming && h.fail === "done");
          return bad ? { data: null, error: DB_ERROR } : { data: [], error: null };
        },
        maybeSingle: async () =>
          h.fail === "org"
            ? { data: null, error: DB_ERROR }
            : {
                data: { timezone: "America/Chicago", service_lines: ["dog_walking"] },
                error: null,
              },
      };
      void cols;
      return q;
    },
  },
}));

import { PORTAL_FALLBACK_MESSAGE } from "@/lib/portal-error";
import { portalListWalks } from "@/lib/portal-walks.functions";
import { chargePortalChangeFee } from "@/lib/portal-change-fees.server";

const TOKEN = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  h.fail = null;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("walk reports (#1446)", () => {
  it.each(["org", "done", "upcoming"] as const)(
    "a failed %s read throws the fallback",
    async (which) => {
      h.fail = which;
      await expect((portalListWalks as any)({ data: { token: TOKEN } })).rejects.toThrow(
        PORTAL_FALLBACK_MESSAGE,
      );
    },
  );
  it("a client with no walks still gets the empty list", async () => {
    expect(await (portalListWalks as any)({ data: { token: TOKEN } })).toEqual({
      reports: [],
      upcomingWindows: {},
    });
  });
});

describe("change fee reads (#1447)", () => {
  const charge = {
    id: "fee-1",
    status: "pending",
    organization_id: "org-1",
    client_id: "c-1",
    request_id: "r-1",
    amount_cents: 500,
    currency: "usd",
    idempotency_key: "k",
  };
  const fake = (read: { org?: unknown; client?: unknown }) => {
    const notes: string[] = [];
    const db: any = {
      rpc: async (fn: string, args: any) => {
        if (fn === "begin_portal_change_fee") return { data: { charge }, error: null };
        if (fn === "note_portal_change_fee_attempt") notes.push(args._status);
        return { data: null, error: null };
      },
      from(table: string) {
        const q: any = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () =>
            table === "organizations" ? (read.org as any) : (read.client as any),
        };
        return q;
      },
    };
    return { db, notes };
  };
  const env = { PORTAL_CHANGE_FEES_CHARGING: "test", STRIPE_CONNECT_SECRET_KEY: "sk_test_x" };

  it("a failed organizations read is 'failed', not 'charging is off'", async () => {
    const { db, notes } = fake({ org: { data: null, error: DB_ERROR } });
    const out = await chargePortalChangeFee("r-1", { db, env } as any);
    expect(out.outcome).toBe("failed");
    expect(notes).toEqual([]);
  });
  it("a failed clients read is 'failed', not 'no saved card'", async () => {
    const { db, notes } = fake({
      org: { data: { portal_change_fees_autocharge: true }, error: null },
      client: { data: null, error: DB_ERROR },
    });
    const out = await chargePortalChangeFee("r-1", { db, env } as any);
    expect(out.outcome).toBe("failed");
    expect(notes).toEqual([]);
  });
  it("a business with charging off keeps 'not_charged'", async () => {
    const { db } = fake({ org: { data: { portal_change_fees_autocharge: false }, error: null } });
    const out = await chargePortalChangeFee("r-1", { db, env } as any);
    expect(out.outcome).toBe("not_charged");
  });
  it("a client with no card keeps 'The client has no saved card.'", async () => {
    const { db } = fake({
      org: { data: { portal_change_fees_autocharge: true }, error: null },
      client: {
        data: { id: "c-1", stripe_customer_id: null, default_payment_method_id: null },
        error: null,
      },
    });
    const out: any = await chargePortalChangeFee("r-1", { db, env } as any);
    expect(out).toMatchObject({ outcome: "not_charged", reason: "The client has no saved card." });
  });
});
