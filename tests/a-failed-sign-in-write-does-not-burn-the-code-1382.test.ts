// #1382: verifyPortalOtp marked the code used BEFORE writing the session. If
// the portal_sessions insert failed, the code was burned and the same code
// failed on retry. Now a failed sign-in puts the code back; the code is still
// single-use (atomic claim) and the attempt limit is untouched.
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const TOKEN = "11111111-1111-4111-8111-111111111111";

const db = vi.hoisted(() => ({
  otp: null as any,
  sessions: [] as any[],
  failSessionInserts: 0,
  cookies: [] as string[],
}));

vi.mock("@tanstack/react-start/server", () => ({
  setCookie: (name: string) => db.cookies.push(name),
  getRequestHeader: () => "vitest",
  getRequest: () => new Request("http://x"),
  getCookie: () => undefined,
  deleteCookie: () => {},
}));

vi.mock("@/integrations/supabase/client.server", () => {
  const otpQuery = (mode: "select" | "update", patch?: any) => {
    const filters: Array<(r: any) => boolean> = [];
    const q: any = {
      eq: (c: string, v: any) => (filters.push((r) => r[c] === v), q),
      is: (c: string, v: any) => (filters.push((r) => r[c] === v), q),
      gte: () => q,
      order: () => q,
      limit: () => q,
      select: () => q,
      maybeSingle: async () => {
        const r = db.otp && filters.every((f) => f(db.otp)) ? db.otp : null;
        return { data: r, error: null };
      },
      then: (res: any, rej: any) => {
        let data: any[] = [];
        if (mode === "update" && db.otp && filters.every((f) => f(db.otp))) {
          Object.assign(db.otp, patch);
          data = [{ id: db.otp.id }];
        }
        return Promise.resolve({ data, error: null }).then(res, rej);
      },
    };
    return q;
  };
  return {
    supabaseAdmin: {
      from: (table: string) => {
        if (table === "portal_otps")
          return {
            select: () => otpQuery("select"),
            update: (patch: any) => otpQuery("update", patch),
          };
        if (table === "portal_sessions")
          return {
            insert: async (row: any) => {
              if (db.failSessionInserts > 0) {
                db.failSessionInserts--;
                return { error: { message: "permission denied for table portal_sessions" } };
              }
              db.sessions.push(row);
              return { error: null };
            },
          };
        if (table === "clients")
          return {
            select: () => {
              const q: any = {
                eq: () => q,
                maybeSingle: async () => ({
                  data: { id: "c1", organization_id: "o1", active: true, display_name: "C", organizations: null },
                  error: null,
                }),
              };
              return q;
            },
          };
        throw new Error("unexpected table " + table);
      },
      rpc: async () => ({
        data: [{ client_id: "c1", organization_id: "o1", token: TOKEN }],
        error: null,
      }),
    },
  };
});

import { verifyPortalOtp } from "@/lib/portal-auth.server";

function freshOtp(code = "123456") {
  db.otp = {
    id: "otp1",
    client_id: "c1",
    code_hash: sha(code),
    expires_at: new Date(Date.now() + 600_000).toISOString(),
    consumed_at: null,
    attempts: 0,
    created_at: new Date().toISOString(),
  };
}

describe("a failed sign-in write does not burn the code (#1382)", () => {
  beforeEach(() => {
    db.sessions = [];
    db.cookies = [];
    db.failSessionInserts = 0;
    freshOtp();
  });

  it("a failed session insert, then a retry with the same code, signs in", async () => {
    db.failSessionInserts = 1;
    await expect(verifyPortalOtp(TOKEN, "123456")).rejects.toThrow(/couldn't finish that/i);
    expect(db.sessions).toHaveLength(0);
    expect(db.cookies).toHaveLength(0);
    expect(db.otp.consumed_at).toBeNull();
    await expect(verifyPortalOtp(TOKEN, "123456")).resolves.toBe(true);
    expect(db.sessions).toHaveLength(1);
    expect(db.cookies).toHaveLength(1);
  });

  it("a code that signed in is refused the second time", async () => {
    await verifyPortalOtp(TOKEN, "123456");
    await expect(verifyPortalOtp(TOKEN, "123456")).rejects.toThrow(/request a new code/i);
    expect(db.sessions).toHaveLength(1);
  });

  it("two simultaneous submissions of one code sign in once", async () => {
    const r = await Promise.allSettled([
      verifyPortalOtp(TOKEN, "123456"),
      verifyPortalOtp(TOKEN, "123456"),
    ]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(db.sessions).toHaveLength(1);
  });

  it("a failed write does not reset or spend attempts, and the limit still holds", async () => {
    db.failSessionInserts = 1;
    await expect(verifyPortalOtp(TOKEN, "123456")).rejects.toThrow();
    expect(db.otp.attempts).toBe(0);
    for (let i = 0; i < 5; i++)
      await expect(verifyPortalOtp(TOKEN, "000000")).rejects.toThrow(/incorrect code/i);
    expect(db.otp.attempts).toBe(5);
    // Even the right code is refused once the limit is reached.
    await expect(verifyPortalOtp(TOKEN, "123456")).rejects.toThrow(/too many attempts/i);
    expect(db.sessions).toHaveLength(0);
  });

  it("a wrong code never signs in or uses the code", async () => {
    await expect(verifyPortalOtp(TOKEN, "999999")).rejects.toThrow(/incorrect code/i);
    expect(db.otp.consumed_at).toBeNull();
    expect(db.sessions).toHaveLength(0);
  });
});
