/* eslint-disable @typescript-eslint/no-explicit-any */
// /api/public/verify-email: a failed read is not "invalid" and a failed write
// is not "verified" (#1440). Both now redirect to verify_error=unavailable.

import { beforeEach, describe, expect, it, vi } from "vitest";

const DB_ERROR = { message: "canceling statement due to statement timeout" };
const h = vi.hoisted(() => ({
  readError: false,
  failTable: null as null | "email_verifications" | "organizations",
  row: null as null | Record<string, unknown>,
  updated: [] as string[],
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opts: any) => ({ options: opts }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from(table: string) {
      const q: any = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () =>
          h.readError ? { data: null, error: DB_ERROR } : { data: h.row, error: null },
        update: () => {
          h.updated.push(table);
          return {
            eq: async () => ({ error: h.failTable === table ? DB_ERROR : null }),
          };
        },
      };
      return q;
    },
  },
}));

import { Route } from "@/routes/api/public/verify-email";

const TOKEN = "11111111-1111-4111-8111-111111111111";
async function visit(): Promise<string | null> {
  const get = (Route as any).options.server.handlers.GET;
  const res: Response = await get({ request: new Request(`https://x.test/v?token=${TOKEN}`) });
  return res.headers.get("Location");
}

beforeEach(() => {
  h.readError = false;
  h.failTable = null;
  h.updated = [];
  h.row = {
    id: "v1",
    organization_id: "org-1",
    expires_at: "2999-01-01T00:00:00Z",
    verified_at: null,
  };
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the verify link", () => {
  it("says unavailable, not invalid, when the token read fails", async () => {
    h.readError = true;
    expect(await visit()).toBe("/dashboard?verify_error=unavailable");
  });

  it("says unavailable, not verified, when marking the token fails", async () => {
    h.failTable = "email_verifications";
    expect(await visit()).toBe("/dashboard?verify_error=unavailable");
  });

  it("says unavailable, not verified, when marking the organization fails", async () => {
    h.failTable = "organizations";
    expect(await visit()).toBe("/dashboard?verify_error=unavailable");
  });

  it("still verifies on a good read and write, and keeps invalid for a missing token", async () => {
    expect(await visit()).toBe("/dashboard?verified=1");
    expect(h.updated).toEqual(["email_verifications", "organizations"]);
    h.row = null;
    expect(await visit()).toBe("/dashboard?verify_error=invalid");
  });
});
