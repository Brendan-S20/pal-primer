// A failed sign-in write, then a failed put-back of the code, each carry an
// email in the error text. Neither log may hold it (only the code).
import { createHash } from "node:crypto";
import { inspect } from "node:util";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const TOKEN = "11111111-1111-4111-8111-111111111111";

type OtpRow = {
  id: string;
  client_id: string;
  code_hash: string;
  expires_at: string;
  consumed_at: string | null;
  attempts: number;
  created_at: string;
};
const db = vi.hoisted(() => ({ otp: null as unknown, logged: [] as unknown[][] }));

vi.mock("@tanstack/react-start/server", () => ({
  setCookie: () => {},
  getRequestHeader: () => "vitest",
  getRequest: () => new Request("http://x"),
  getCookie: () => undefined,
  deleteCookie: () => {},
}));

vi.mock("@/integrations/supabase/client.server", () => {
  const query = (mode: "select" | "update", patch?: Partial<OtpRow>) => {
    const filters: Array<(r: OtpRow) => boolean> = [];
    const q = {
      eq: (c: keyof OtpRow, v: unknown) => (filters.push((r) => r[c] === v), q),
      is: (c: keyof OtpRow, v: unknown) => (filters.push((r) => r[c] === v), q),
      gte: () => q,
      order: () => q,
      limit: () => q,
      select: () => q,
      maybeSingle: async () => {
        const row = db.otp as OtpRow;
        return { data: filters.every((f) => f(row)) ? row : null, error: null };
      },
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
        new Promise((resolve) => {
          const row = db.otp as OtpRow;
          // The put-back (consumed_at: null) throws, text naming the address.
          if (mode === "update" && patch?.consumed_at === null)
            throw new Error("cannot update the code for pat@example.test");
          let data: Array<{ id: string }> = [];
          if (mode === "update" && filters.every((f) => f(row))) {
            Object.assign(row, patch);
            data = [{ id: row.id }];
          }
          resolve({ data, error: null });
        }).then(res, rej),
    };
    return q;
  };
  return {
    supabaseAdmin: {
      from: (table: string) => {
        if (table === "portal_otps")
          return {
            select: () => query("select"),
            update: (patch: Partial<OtpRow>) => query("update", patch),
          };
        if (table === "portal_sessions")
          return {
            insert: async () => ({
              error: { code: "42501", message: "denied for pat@example.test" },
            }),
          };
        if (table === "clients")
          return {
            select: () => {
              const q = {
                eq: () => q,
                maybeSingle: async () => ({
                  data: {
                    id: "c1",
                    organization_id: "o1",
                    active: true,
                    display_name: "C",
                    organizations: null,
                  },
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

beforeEach(() => {
  db.logged = [];
  db.otp = {
    id: "otp1",
    client_id: "c1",
    code_hash: sha("123456"),
    expires_at: new Date(Date.now() + 600_000).toISOString(),
    consumed_at: null,
    attempts: 0,
    created_at: new Date().toISOString(),
  } satisfies OtpRow;
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void db.logged.push(a));
});

describe("a failed sign-in logs no address", () => {
  it("neither the failed write nor the failed put-back logs an '@'", async () => {
    await expect(verifyPortalOtp(TOKEN, "123456")).rejects.toThrow(/couldn't finish that/i);
    const text = inspect(db.logged, { depth: 5 });
    expect(text).toContain("could not put a sign-in code back");
    expect(text).toContain("42501");
    expect(text).not.toContain("@");
  });
});
