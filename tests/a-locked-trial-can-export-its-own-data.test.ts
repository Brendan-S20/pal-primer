/* eslint-disable @typescript-eslint/no-explicit-any -- module mocks stand in for server-fn and Supabase types */
// #1220 (Brendan, 2026-12-07): a trial that ended without a plan can export its
// own data, as an ended plan can. The server function is what decides, so it is
// run here as written, with the real permission and lock checks, over a fake
// database holding two businesses.
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  read: [] as string[],
}));

vi.mock("@tanstack/react-start", () => ({
  createServerOnlyFn: (fn: any) => fn,
  useServerFn: (f: any) => f,
  createServerFn: () => {
    const b: any = { middleware: () => b, handler: (h: any) => h };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/impersonation-session.server", () => ({
  assertImpersonationSessionActive: async () => {},
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: (table: string) => query(table) },
}));

function query(table: string) {
  let rows = db.tables[table] ?? [];
  const q: any = {
    select: () => q,
    eq: (col: string, val: unknown) => ((rows = rows.filter((r) => r[col] === val)), q),
    in: (col: string, vals: unknown[]) => ((rows = rows.filter((r) => vals.includes(r[col]))), q),
    order: () => q,
    range: () => q,
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    then: (res: any, rej: any) => {
      db.read.push(table);
      return Promise.resolve({ data: rows, error: null }).then(res, rej);
    },
  };
  return q;
}

import { EXPORT_TABLES, exportAccountData } from "@/lib/account-export.functions";
import { forgetAccountLocks, refuseIfLocked } from "@/lib/account-lock.server";
import { accountLockFor } from "@/lib/account-lock";
import { ExportDataCard } from "@/components/billing/ExportDataCard";

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

const trial = (endedDaysAgo: number) => ({
  plan_status: "trialing",
  billing_status: "free",
  trial_ends_at: ago(endedDaysAgo),
  stripe_subscription_id: null,
  current_period_end: null,
});
const cancelled = (endedDaysAgo: number) => ({
  plan_status: "canceled",
  billing_status: "canceled",
  trial_ends_at: null,
  stripe_subscription_id: "sub_old",
  current_period_end: ago(endedDaysAgo),
});

function seed(mine: Record<string, unknown>) {
  const org = (id: string, state: Record<string, unknown>) => ({
    id,
    name: id,
    created_at: "2026-09-01T00:00:00Z",
    is_comped: false,
    suspended_at: null,
    ...state,
  });
  db.read = [];
  db.tables = { organizations: [org("org-a", mine), org("org-b", trial(2))] };
  for (const t of EXPORT_TABLES) {
    db.tables[t] = [
      { id: `${t}-a`, organization_id: "org-a" },
      { id: `${t}-b`, organization_id: "org-b" },
    ];
  }
  db.tables.invoice_line_items = [
    { id: "line-a", invoice_id: "invoices-a" },
    { id: "line-b", invoice_id: "invoices-b" },
  ];
}

/** The caller's own client: their membership, and what their owner toggled. */
function caller(role: string | null, overrides: Array<Record<string, unknown>> = []) {
  return {
    rpc: async () => ({ data: [], error: null }),
    from: (table: string) => {
      const q: any = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({
          data: role ? { organization_id: "org-a", role } : null,
          error: null,
        }),
        then: (res: any) =>
          Promise.resolve({
            data: table === "role_permission_overrides" ? overrides : [],
            error: null,
          }).then(res),
      };
      return q;
    },
  };
}

const run = (role: string | null, extra: Record<string, unknown> = {}, overrides = [] as any[]) =>
  (exportAccountData as any)({
    context: { supabase: caller(role, overrides), userId: "user-1" },
    ...extra,
  });

const tablesRead = () => db.read.filter((t) => t !== "organizations");

describe("who the server lets export", () => {
  beforeEach(() => forgetAccountLocks());

  it("a locked trial's owner gets the business's own file", async () => {
    seed(trial(2));
    const file = await run("owner");
    expect(file.organization.id).toBe("org-a");
    for (const t of EXPORT_TABLES) {
      expect(file.tables[t], t).toEqual([{ id: `${t}-a`, organization_id: "org-a" }]);
    }
    expect(file.tables.invoice_line_items).toEqual([{ id: "line-a", invoice_id: "invoices-a" }]);
  });

  it("an ended plan still can", async () => {
    seed(cancelled(10));
    expect((await run("owner")).tables.clients).toHaveLength(1);
  });

  it.each([
    ["trial", trial(31)],
    ["plan", cancelled(31)],
  ])("a %s that ended more than 30 days ago cannot, and nothing is read", async (_, state) => {
    seed(state);
    await expect(run("owner")).rejects.toThrow(
      "The 30 days to export this account's data have passed.",
    );
    expect(tablesRead()).toEqual([]);
  });

  it.each(["office_manager", "dispatcher", "tech"])(
    "a %s on a locked trial still cannot, even with a stored override",
    async (role) => {
      seed(trial(2));
      await expect(
        run(role, {}, [{ permission: "manage_org_billing", allowed: true }]),
      ).rejects.toThrow("Not authorized");
      expect(tablesRead()).toEqual([]);
    },
  );

  it("another business's data is refused: no id the caller sends is read", async () => {
    seed(trial(2));
    const file = await run("owner", { data: { organizationId: "org-b", orgId: "org-b" } });
    expect(JSON.stringify(file)).not.toMatch(/org-b|-b"/);
  });

  it("someone who belongs to no business gets nothing", async () => {
    seed(trial(2));
    await expect(run(null)).rejects.toThrow("No organization for user");
    expect(db.read).toEqual([]);
  });

  it("the lock lets the export call through and still refuses the rest", async () => {
    const lock = accountLockFor({ ...trial(2), created_at: "2026-09-01T00:00:00Z" });
    const lookup = async () => ({ lock });
    const authorization = `Bearer x.${Buffer.from('{"sub":"user-1"}').toString("base64url")}.y`;
    const call = (filename: string, name: string) =>
      refuseIfLocked({ authorization, meta: { filename, name }, lookup });
    await expect(
      call("src/lib/account-export.functions.ts", "exportAccountData"),
    ).resolves.toBeUndefined();
    await expect(call("src/lib/clients.functions.ts", "listClients")).rejects.toThrow(/locked/);
  });
});

describe("the Your data card on Plan & billing", () => {
  const card = (endedDaysAgo: number, canChoosePlan: boolean) => {
    vi.stubGlobal("React", React);
    const qc = new QueryClient();
    const lock = accountLockFor({ ...trial(endedDaysAgo), created_at: "2026-09-01T00:00:00Z" });
    qc.setQueryData(["account-lock"], { ...lock, canChoosePlan });
    return renderToStaticMarkup(
      createElement(QueryClientProvider, { client: qc }, createElement(ExportDataCard)),
    );
  };

  it("shows a locked trial's owner the button and the last day", () => {
    expect(card(2, true)).toMatch(/Available until .+Export your data/);
  });

  it("stays hidden from a non-owner, and after the 30 days", () => {
    expect(card(2, false)).toBe("");
    expect(card(31, true)).toBe("");
  });
});
