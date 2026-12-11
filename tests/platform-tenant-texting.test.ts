/* eslint-disable @typescript-eslint/no-explicit-any -- stand-in client, same as the other handler tests */
import { beforeEach, describe, expect, it, vi } from "vitest";

// #1129: the tenant Texting card's server function is platform-admin only,
// read-only, and never returns a credential.

let context: { supabase: unknown; userId: string };
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (d: unknown): unknown => d;
    const b: any = {
      middleware: () => b,
      inputValidator: (v: typeof validate) => ((validate = v), b),
      handler:
        (h: any) =>
        async ({ data }: { data?: unknown } = {}) =>
          h({ data: validate(data), context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/twilio-provisioning.server", () => ({ scrub: (s: string) => s }));

const h = vi.hoisted(() => ({
  tables: {} as Record<string, any>,
  touched: [] as string[],
  writes: 0,
}));

vi.mock("@/integrations/supabase/client.server", () => {
  const query = (table: string) => {
    h.touched.push(table);
    let statuses: string[] = [];
    let head = false;
    const q: any = {
      select: (_c: string, o?: any) => ((head = Boolean(o?.head)), q),
      eq: () => q,
      gte: () => q,
      in: (_c: string, v: string[]) => ((statuses = v), q),
      maybeSingle: async () => ({ data: h.tables[table] ?? null, error: null }),
      then: (res: any) => {
        const count = head ? (statuses.includes("failed") ? 2 : 5) : undefined;
        return Promise.resolve({ data: null, count, error: null }).then(res);
      },
    };
    for (const w of ["insert", "update", "delete", "upsert"]) q[w] = () => ((h.writes += 1), q);
    return q;
  };
  return { supabaseAdmin: { from: query } };
});

const { getTenantTexting } = await import("@/lib/platform-tenant-texting.functions");
const ORG = "11111111-1111-4111-8111-111111111111";
const as = (admin: boolean) => {
  context = { userId: "me", supabase: { rpc: async () => ({ data: admin, error: null }) } };
};

beforeEach(() => {
  h.touched = [];
  h.writes = 0;
  h.tables = {
    organizations: { id: ORG },
    org_texting_registrations: {
      status: "rejected",
      rejection_reason: "Bad use case",
      rejection_code: "30493",
      resubmit_deadline: "2026-12-09T00:00:00Z",
      last_error: null,
      submitted_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-02T00:00:00Z",
    },
    org_twilio_credentials: null,
  };
});

describe("getTenantTexting", () => {
  it("rejects a signed-in non-admin before reading any data", async () => {
    as(false);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    // The screen gets one plain sentence; the reason goes to the log (#1478).
    await expect((getTenantTexting as any)({ data: { organization_id: ORG } })).rejects.toThrow(
      "Texting settings could not load. Try again.",
    );
    expect(log).toHaveBeenCalledWith("getTenantTexting: load failed", "Forbidden");
    log.mockRestore();
    expect(h.touched).toEqual([]);
  });

  it("rejects a malformed organization id", async () => {
    as(true);
    await expect(
      (getTenantTexting as any)({ data: { organization_id: "nope" } }),
    ).rejects.toThrow();
  });

  it("returns state, registration and counts for an admin, with no writes", async () => {
    as(true);
    const r = await (getTenantTexting as any)({ data: { organization_id: ORG } });
    expect(r).toMatchObject({
      state: "needs_attention",
      has_credentials: false,
      from_number: null,
      sms_30d: { sent: 5, failed: 2 },
      registration: { status: "rejected", rejection_code: "30493" },
    });
    expect(h.writes).toBe(0);
  });

  it("says yes/no for credentials and never returns a secret", async () => {
    as(true);
    h.tables.org_twilio_credentials = {
      sms_from_number: "+15550001111",
      account_sid: "ACsecret",
      auth_token: "tok",
    };
    const r = await (getTenantTexting as any)({ data: { organization_id: ORG } });
    expect(r).toMatchObject({
      state: "active",
      has_credentials: true,
      from_number: "+15550001111",
    });
    expect(JSON.stringify(r)).not.toMatch(/ACsecret|tok"/);
  });

  it("reports no registration as null (Not filed)", async () => {
    as(true);
    h.tables.org_texting_registrations = null;
    const r = await (getTenantTexting as any)({ data: { organization_id: ORG } });
    expect(r.registration).toBeNull();
    expect(r.state).toBe("not_added");
  });
});
