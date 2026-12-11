/* eslint-disable @typescript-eslint/no-explicit-any */
// Portal sign-in reads that fail are not "signed out", "bad code" or "gone"
// (#1435, #1436), and the code rate-limit read fails closed (#1442).
//
// The server dropped each read's error, so a database blip looked like an
// ended session, a wrong code, or a missing account, and a failed rate-limit
// read skipped the limit and sent another code. Each now throws the portal's
// existing fallback sentence. A truly missing row keeps today's message.

import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Fail = null | "session" | "rate" | "candidates" | "latest" | "choose";
const h = vi.hoisted(() => ({
  fail: null as Fail,
  inserts: [] as Array<{ table: string; row: unknown }>,
  cookies: {} as Record<string, string>,
}));

const ORG = "org-1";
const CLIENT = {
  id: "client-1",
  organization_id: ORG,
  display_name: "Pat",
  primary_phone: null,
  primary_email: "pat@example.test",
  active: true,
  portal_token: "tok-1",
  organizations: {
    name: "Acme",
    portal_slug: "acme",
    logo_url: null,
    brand_color: null,
    timezone: null,
  },
};
const DB_ERROR = { message: "canceling statement due to statement timeout" };

function answer(st: {
  table: string;
  op: string;
  eq: Record<string, unknown>;
  limit?: number;
  head: boolean;
}) {
  const err = { data: null, error: DB_ERROR };
  const ok = (data: unknown) => ({ data, error: null, count: 0 });
  if (st.table === "clients") {
    if (st.eq.portal_token) return ok(CLIENT);
    return h.fail === "choose" ? err : ok(CLIENT);
  }
  if (st.table === "organizations") return ok({ id: ORG, name: "Acme", portal_slug: "acme" });
  if (st.table === "portal_sessions") return h.fail === "session" ? err : ok(null);
  if (st.table === "portal_otps" && st.op === "select") {
    if (st.limit === 1) return h.fail === "latest" ? err : ok(null);
    if (st.limit === 200) return h.fail === "candidates" ? err : ok([]);
    return h.fail === "rate" ? err : ok([]);
  }
  return ok(null);
}

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from(table: string) {
      const st = {
        table,
        op: "select",
        eq: {} as Record<string, unknown>,
        limit: undefined as number | undefined,
        head: false,
      };
      const q: any = {
        select: (_c?: string, o?: { head?: boolean }) => ((st.head = !!o?.head), q),
        delete: () => ((st.op = "delete"), q),
        update: () => ((st.op = "update"), q),
        insert: (row: unknown) => (h.inserts.push({ table, row }), (st.op = "insert"), q),
        eq: (c: string, v: unknown) => ((st.eq[c] = v), q),
        is: () => q,
        gte: () => q,
        lt: () => q,
        order: () => q,
        limit: (n: number) => ((st.limit = n), q),
        maybeSingle: () => Promise.resolve(answer(st)),
        single: () => Promise.resolve(answer(st)),
        then: (res: any, rej: any) => Promise.resolve(answer(st)).then(res, rej),
      };
      return q;
    },
  },
}));
vi.mock("@tanstack/react-start/server", () => ({
  getCookie: (name: string) => h.cookies[name] ?? "raw-cookie",
  getRequestIP: () => "203.0.113.9",
}));
vi.mock("@/lib/account-lock.server", () => ({
  lockForOrg: async () => ({ locked: false }),
  lockForOrgOrThrow: async () => ({ locked: false }),
}));

import { PORTAL_FALLBACK_MESSAGE } from "@/lib/portal-error";
import {
  getPortalSession,
  issuePortalOtp,
  portalChooseClient,
  portalRedeemOrgCode,
} from "@/lib/portal-auth.server";

const sha = (v: string) => createHash("sha256").update(v).digest("hex");

beforeEach(() => {
  h.fail = null;
  h.inserts = [];
  h.cookies = {};
  process.env.SERVICE_ROLE_KEY = "test-service-key";
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("a failed portal_sessions read (#1435)", () => {
  it("throws the fallback sentence, not a sign-in request", async () => {
    h.fail = "session";
    await expect(getPortalSession("tok-1")).rejects.toThrow(PORTAL_FALLBACK_MESSAGE);
  });
  it("still answers null when there is no such session", async () => {
    expect(await getPortalSession("tok-1")).toBeNull();
  });
});

describe("a failed code read (#1436)", () => {
  it("company code: throws the fallback, not 'isn't valid or has expired'", async () => {
    h.fail = "candidates";
    await expect(portalRedeemOrgCode("acme", "123456")).rejects.toThrow(PORTAL_FALLBACK_MESSAGE);
  });
  it("company code: a wrong code keeps its message", async () => {
    await expect(portalRedeemOrgCode("acme", "123456")).rejects.toThrow(
      "That code isn't valid or has expired. Request a new one.",
    );
  });
  it("choosing an account: throws the fallback, not 'no longer available'", async () => {
    h.fail = "choose";
    const exp = Date.now() + 60_000;
    const body = `${ORG}.${sha("pat@example.test")}.${exp}`;
    const mac = sha(`test-service-key.${body}`).slice(0, 32);
    h.cookies = { hs_portal_pick: `${body}.${mac}` };
    await expect(portalChooseClient("client-1")).rejects.toThrow(PORTAL_FALLBACK_MESSAGE);
  });
});

describe("a failed rate-limit read fails closed (#1442)", () => {
  it("refuses with the fallback and writes no code", async () => {
    h.fail = "rate";
    await expect(issuePortalOtp("tok-1", "email")).rejects.toThrow(PORTAL_FALLBACK_MESSAGE);
    expect(h.inserts.filter((i) => i.table === "portal_otps")).toEqual([]);
  });
});
