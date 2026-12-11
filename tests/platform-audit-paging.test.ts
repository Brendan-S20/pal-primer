/* eslint-disable @typescript-eslint/no-explicit-any -- stand-in client, same as the other handler tests */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { auditDayRange } from "@/lib/platform-audit";

// #1129 item 8: the Audit page pages through the whole table, filters by date
// together with the search, and names the actor on every row it shows.

let context: { supabase: unknown; userId: string };
vi.mock("@tanstack/react-start", () => ({
  createServerOnlyFn: (fn: any) => fn,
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
  audit: [] as any[],
  orgs: [] as any[],
  users: [] as any[],
  touched: [] as string[],
  listUsers: vi.fn(),
  getUserById: vi.fn(),
}));

// Applies the filters it is given, so a wrong bound or cursor changes the answer.
vi.mock("@/integrations/supabase/client.server", () => {
  const time = (v: string) => Date.parse(v);
  const query = (table: string) => {
    h.touched.push(table);
    let rows: any[] = [...(table === "platform_admin_audit" ? h.audit : h.orgs)];
    const order: string[] = [];
    let limit = Infinity;
    const q: any = {
      select: () => q,
      order: (col: string, o: { ascending: boolean }) => {
        expect(o.ascending).toBe(false);
        order.push(col);
        return q;
      },
      limit: (n: number) => ((limit = n), q),
      in: (col: string, ids: string[]) => ((rows = rows.filter((r) => ids.includes(r[col]))), q),
      gte: (col: string, v: string) => ((rows = rows.filter((r) => time(r[col]) >= time(v))), q),
      lt: (col: string, v: string) => ((rows = rows.filter((r) => time(r[col]) < time(v))), q),
      or: (expr: string) => {
        const m = /^created_at\.lt\."([^"]+)",and\(created_at\.eq\."\1",id\.lt\."([^"]+)"\)$/.exec(
          expr,
        );
        if (!m) throw new Error(`unexpected filter ${expr}`);
        const [, at, id] = m;
        rows = rows.filter(
          (r) => time(r.created_at) < time(at) || (time(r.created_at) === time(at) && r.id < id),
        );
        return q;
      },
      then: (res: any, rej: any) => {
        rows.sort((a, b) => {
          for (const col of order) if (a[col] !== b[col]) return a[col] < b[col] ? 1 : -1;
          return 0;
        });
        return Promise.resolve({ data: rows.slice(0, limit), error: null }).then(res, rej);
      },
    };
    return q;
  };
  return {
    supabaseAdmin: {
      from: query,
      auth: { admin: { listUsers: h.listUsers, getUserById: h.getUserById } },
    },
  };
});

const { getPlatformAudit } = await import("@/lib/platform.functions");
const read = (data: Record<string, unknown> = {}) => (getPlatformAudit as any)({ data });

const as = (admin: boolean) => {
  context = { userId: "me", supabase: { rpc: async () => ({ data: admin, error: null }) } };
};

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const BASE = Date.parse("2026-12-01T00:00:00Z");
/** Row `n` is `n` minutes after BASE, so a higher number is newer. */
const row = (n: number, extra: Record<string, unknown> = {}) => ({
  id: uuid(n),
  actor_user_id: `actor-${n}`,
  organization_id: null,
  action: "update_plan",
  before_json: null,
  after_json: null,
  created_at: new Date(BASE + n * 60_000).toISOString().replace("Z", "+00:00"),
  ...extra,
});
const seed = (count: number) => {
  h.audit = Array.from({ length: count }, (_, i) => row(i + 1));
  h.users = h.audit.map((r, i) => ({ id: r.actor_user_id, email: `a${i + 1}@x.test` }));
};
const readAll = async (data: Record<string, unknown> = {}) => {
  const pages: any[] = [];
  let cursor: unknown;
  do {
    const page = await read({ ...data, cursor });
    pages.push(page);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && pages.length < 100);
  return pages;
};

beforeEach(() => {
  as(true);
  h.audit = [];
  h.orgs = [];
  h.users = [];
  h.touched = [];
  h.listUsers.mockReset().mockImplementation(async ({ page, perPage }) => ({
    data: { users: h.users.slice((page - 1) * perPage, page * perPage) },
    error: null,
  }));
  h.getUserById.mockReset().mockImplementation(async (id: string) => ({
    data: { user: h.users.find((u) => u.id === id) ?? null },
  }));
});

describe("access", () => {
  it("reads nothing for someone who is not a platform admin", async () => {
    seed(3);
    as(false);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    // The screen gets one plain sentence; the reason goes to the log (#1478).
    await expect(read({ search: "a1" })).rejects.toThrow("This page could not load. Try again.");
    expect(log).toHaveBeenCalledWith("getPlatformAudit: load failed", "Forbidden");
    log.mockRestore();
    expect(h.touched).toEqual([]);
    expect(h.listUsers).not.toHaveBeenCalled();
  });

  it("refuses a cursor or date that is not one", async () => {
    await expect(
      read({ cursor: { createdAt: '2026-12-01",id.gt."', id: uuid(1) } }),
    ).rejects.toThrow();
    await expect(
      read({ cursor: { createdAt: "2026-12-01T00:00:00Z", id: "1)" } }),
    ).rejects.toThrow();
    await expect(read({ from: "yesterday" })).rejects.toThrow();
    expect(h.touched).toEqual([]);
  });
});

describe("paging", () => {
  it("walks the whole table newest first, past 200 rows, with no gap or repeat", async () => {
    seed(230);
    const pages = await readAll();
    expect(pages.map((p) => p.rows.length)).toEqual([50, 50, 50, 50, 30]);
    expect(pages.flatMap((p) => p.rows.map((r: any) => r.id))).toEqual(
      Array.from({ length: 230 }, (_, i) => uuid(230 - i)),
    );
  });

  it("does not lose rows that share a timestamp across a page edge", async () => {
    const at = "2026-12-01T00:00:00.123456+00:00";
    h.audit = Array.from({ length: 120 }, (_, i) => row(i + 1, { created_at: at }));
    const ids = (await readAll()).flatMap((p) => p.rows.map((r: any) => r.id));
    expect(new Set(ids).size).toBe(120);
    expect(ids).toHaveLength(120);
  });

  it("offers nothing older when the last page is exactly full", async () => {
    seed(50);
    expect((await read()).nextCursor).toBeNull();
  });
});

describe("dates and search", () => {
  it("keeps from (included) to until (excluded), on every page", async () => {
    seed(200);
    const pages = await readAll({ from: row(41).created_at, until: row(121).created_at });
    const ids = pages.flatMap((p) => p.rows.map((r: any) => r.id));
    expect(ids).toEqual(Array.from({ length: 80 }, (_, i) => uuid(120 - i)));
  });

  it("finds an old event by actor email or impersonation target, beyond the newest page", async () => {
    seed(700);
    h.audit[2] = row(3, { after_json: { target_email: "bob@acme.test" } });
    expect((await read({ search: "a7@x.test" })).rows.map((r: any) => r.id)).toEqual([uuid(7)]);
    expect((await read({ search: "BOB@" })).rows.map((r: any) => r.id)).toEqual([uuid(3)]);
  });

  it("applies the search inside the date range", async () => {
    seed(100);
    h.orgs = [{ id: "o1", name: "Acme" }];
    for (const n of [5, 50, 95]) h.audit[n - 1] = row(n, { organization_id: "o1" });
    const out = await read({ search: "acme", from: row(10).created_at, until: row(90).created_at });
    expect(out.rows.map((r: any) => r.id)).toEqual([uuid(50)]);
    expect(out.nextCursor).toBeNull();
  });

  it("pages through search results without a gap", async () => {
    seed(130);
    const pages = await readAll({ search: "update_plan" });
    expect(pages.map((p) => p.rows.length)).toEqual([50, 50, 30]);
    expect(new Set(pages.flatMap((p) => p.rows.map((r: any) => r.id))).size).toBe(130);
  });

  it("hands back a cursor when the scan limit is reached, and continues from it", async () => {
    seed(2300);
    h.audit[0] = row(1, { action: "delete_org" });
    const first = await read({ search: "delete_org" });
    expect(first.rows).toEqual([]);
    expect(first.nextCursor).toEqual({ createdAt: row(301).created_at, id: uuid(301) });
    const second = await read({ search: "delete_org", cursor: first.nextCursor });
    expect(second.rows.map((r: any) => r.id)).toEqual([uuid(1)]);
    expect(second.nextCursor).toBeNull();
  });
});

describe("actor emails", () => {
  it("names all 50 actors of a page from one list call, with no per-row call", async () => {
    seed(60);
    h.audit.push(row(61, { actor_user_id: null }));
    const out = await read();
    expect(out.rows[0].actor_email).toBeNull();
    expect(out.rows.slice(1).every((r: any) => /@x\.test$/.test(r.actor_email))).toBe(true);
    expect(h.listUsers).toHaveBeenCalledTimes(1);
    expect(h.getUserById).not.toHaveBeenCalled();
  });

  it("names more than 50 actors while searching, still from one list call", async () => {
    seed(400);
    const out = await read({ search: "a12@x.test" });
    expect(out.rows).toHaveLength(1);
    expect(h.listUsers).toHaveBeenCalledTimes(1);
    expect(h.getUserById).not.toHaveBeenCalled();
  });

  it("reads further account pages only when an actor is not on the first", async () => {
    seed(1);
    h.users = [...Array.from({ length: 1000 }, (_, i) => ({ id: `other-${i}` })), ...h.users];
    expect((await read()).rows[0].actor_email).toBe("a1@x.test");
    expect(h.listUsers).toHaveBeenCalledTimes(2);
  });

  it("leaves a deleted account unnamed without asking again", async () => {
    seed(2);
    h.users = [h.users[0]];
    expect((await read()).rows.map((r: any) => r.actor_email)).toEqual([null, "a1@x.test"]);
    expect(h.getUserById).not.toHaveBeenCalled();
  });

  it("falls back to single lookups when the account list cannot be read", async () => {
    seed(60);
    h.listUsers.mockResolvedValue({
      data: null,
      error: { message: "Database error finding users" },
    });
    const out = await read();
    expect(out.rows.every((r: any) => r.actor_email)).toBe(true);
    expect(h.getUserById).toHaveBeenCalledTimes(50);
  });
});

describe("the day pickers", () => {
  it("covers both chosen days whole, in the reader's zone", () => {
    expect(auditDayRange("2026-12-01", "2026-12-01")).toEqual({
      from: new Date(2026, 11, 1).toISOString(),
      until: new Date(2026, 11, 2).toISOString(),
    });
  });

  it("ignores an empty or half-typed date", () => {
    expect(auditDayRange("", "0002-12-01")).toEqual({ from: undefined, until: undefined });
  });
});
