/* eslint-disable @typescript-eslint/no-explicit-any -- stand-in clients, same as the other handler tests */
import { beforeEach, describe, expect, it, vi } from "vitest";

// #1129 section B: the Platform Admin user log. Refuses a non-admin before any
// read, merges the five sources newest first, and still loads when the
// database step (sign-in log function, role-change table) is not applied.

let context: { supabase: any; userId: string };
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (data: unknown): unknown => data;
    const builder: any = {
      middleware: () => builder,
      inputValidator: (v: typeof validate) => { validate = v; return builder; },
      handler: (handler: any) => async ({ data }: { data?: unknown } = {}) =>
        handler({ data: validate(data), context }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));

const h = vi.hoisted(() => ({
  tables: {} as Record<string, any>,
  touched: [] as string[],
  selects: [] as string[],
  writes: 0,
}));

vi.mock("@/integrations/supabase/client.server", () => {
  const from = (table: string) => {
    h.touched.push(table);
    const q: any = {};
    for (const m of ["order", "limit", "lt", "ilike", "not", "eq", "neq", "in"]) q[m] = () => q;
    q.select = (cols: string) => { h.selects.push(`${table}: ${cols}`); return q; };
    for (const w of ["insert", "update", "delete", "upsert"]) q[w] = () => { h.writes += 1; return q; };
    q.then = (res: any) => {
      const t = h.tables[table];
      return Promise.resolve(t && "error" in t ? { data: null, error: t.error } : { data: t ?? [], error: null }).then(res);
    };
    return q;
  };
  return {
    supabaseAdmin: {
      from,
      auth: { admin: { getUserById: async (id: string) => ({ data: { user: { email: `${id}@people.example.test` } } }) } },
    },
  };
});

const { getPlatformUserLog } = await import("@/lib/platform-user-log.functions");

const as = (admin: boolean, authLog: any = { data: [], error: null }) => {
  const rpc = vi.fn(async (name: string) => (name === "is_platform_admin" ? { data: admin, error: null } : authLog));
  context = { userId: "me", supabase: { rpc } };
  return rpc;
};
const call = (d?: unknown) => (getPlatformUserLog as any)({ data: d });

beforeEach(() => {
  h.touched = []; h.selects = []; h.writes = 0;
  h.tables = {
    org_invites: [{ id: "i1", email: "new@people.example.test", role: "office_manager", status: "pending", created_at: "2026-12-01T10:00:00Z", accepted_at: "2026-12-01T11:00:00Z", invited_by: "u9", organization_id: "o1" }],
    user_role_changes: [{ id: "c1", organization_id: "o1", user_id: "u2", old_role: "technician", new_role: "office_manager", changed_by: "u9", changed_at: "2026-12-01T12:00:00Z" }],
    platform_admin_audit: [{ id: "a1", actor_user_id: "u9", organization_id: "o1", action: "suspend_org", created_at: "2026-12-01T09:00:00Z" }],
    platform_stripe_events: [{ id: "evt_1", type: "invoice.paid", received_at: "2026-12-01T08:00:00Z", error: null }],
    organizations: [{ id: "o1", name: "Acme Yard Services" }],
  };
});

describe("getPlatformUserLog", () => {
  it("refuses a signed-in non-admin before reading anything", async () => {
    const rpc = as(false);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    // The screen gets one plain sentence; the reason goes to the log (#1478).
    await expect(call()).rejects.toThrow("This page could not load. Try again.");
    expect(log).toHaveBeenCalledWith("getPlatformUserLog: load failed", "Forbidden");
    log.mockRestore();
    expect(h.touched).toEqual([]);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("is_platform_admin", { _user_id: "me" });
  });

  it("merges every source newest first, with business names and no writes", async () => {
    as(true, { data: [{ logged_at: "2026-12-01T13:00:00Z", action: "login", actor_email: "pat@people.example.test", user_id: "u1", ip_address: "203.0.113.9" }], error: null });
    const r = await call();
    expect(r.rows.map((x: any) => x.kind)).toEqual(["signin", "role", "invite", "invite", "admin", "billing"]);
    expect(r.rows[0].description).toBe("Signed in from 203.0.113.9");
    expect(r.rows[1]).toMatchObject({ org: "Acme Yard Services", who: "u9@people.example.test" });
    expect(r.rows[1].description).toContain("Role changed from technician to office manager");
    expect(r.missing).toEqual([]);
    expect(h.writes).toBe(0);
  });

  it("never selects a payload, token or invite token", async () => {
    as(true);
    await call();
    const cols = h.selects.join("\n");
    expect(cols).not.toMatch(/payload|token|before_json|after_json/);
  });

  it("still loads, and says what is missing, before the database step", async () => {
    as(true, { data: null, error: { code: "PGRST202", message: "Could not find the function public.platform_auth_log" } });
    h.tables.user_role_changes = { error: { code: "PGRST205", message: "Could not find the table 'public.user_role_changes' in the schema cache" } };
    const r = await call();
    expect([...r.missing].sort()).toEqual(["auth", "roles"]);
    expect(r.rows.length).toBe(4);
  });

  it("raises a real failure from another source instead of hiding it", async () => {
    as(true);
    h.tables.platform_stripe_events = { error: { code: "XX000", message: "boom" } };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    // Still raised, not hidden: the page says one sentence, the log keeps "boom" (#1478).
    await expect(call()).rejects.toThrow("This page could not load. Try again.");
    expect(log).toHaveBeenCalledWith("getPlatformUserLog: load failed", expect.stringContaining("boom"));
    log.mockRestore();
  });

  it("rejects a bad filter", async () => {
    as(true);
    await expect(call({ filter: "everything" })).rejects.toThrow();
  });

  it("the billing chip reads only billing sources", async () => {
    as(true);
    await call({ filter: "billing" });
    expect(h.touched).toContain("platform_stripe_events");
    expect(h.touched).not.toContain("org_invites");
    expect(h.touched).not.toContain("user_role_changes");
  });

  it("pages: a full source hands back the time of the last row", async () => {
    as(true);
    const r = await call({ limit: 2 });
    expect(r.rows).toHaveLength(2);
    expect(r.nextBefore).toBe(r.rows[1].at);
  });
});
