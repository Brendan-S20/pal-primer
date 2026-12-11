// /email/unsubscribe: a failed token read is not "invalid or expired" (#1431).
// A read error used to fall through to the client-token path and answer 404,
// so a working opt-out link read as dead. It is now a 500, which the page
// words as "couldn't reach HoundStack". A failed read never spends the token
// and never skips suppression; a truly unknown token is still a 404.

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  row: null as null | { token: string; email: string; used_at: string | null },
  readError: false,
  stateError: false,
  clientState: "invalid" as string,
  suppressed: [] as string[],
  redeemCalls: 0,
  updates: 0,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: (table: string) => {
      if (table === "suppressed_emails")
        return {
          upsert: async (r: Row) => (h.suppressed.push(String(r.email)), { error: null }),
        };
      if (table !== "email_unsubscribe_tokens") throw new Error(`unexpected table ${table}`);
      let isUpdate = false;
      const q = {
        select: () => q,
        eq: () => q,
        is: () => q,
        update: () => ((isUpdate = true), q),
        maybeSingle: async () =>
          h.readError
            ? { data: null, error: { code: "57014", message: "timeout" } }
            : { data: h.row, error: null },
        then: (res: (v: unknown) => void) => (h.updates++, res({ error: null })),
      };
      void isUpdate;
      return q;
    },
    rpc: async (fn: string) => {
      if (fn === "client_unsubscribe_token_state")
        return h.stateError
          ? { data: null, error: { code: "57014", message: "timeout" } }
          : { data: h.clientState, error: null };
      h.redeemCalls++;
      return { data: "invalid", error: null };
    },
  }),
}));

type Handler = (ctx: { request: Request }) => Promise<Response>;
async function call(method: "GET" | "POST") {
  const mod = await import("@/routes/email/unsubscribe");
  const handlers = (
    mod.Route as unknown as { options: { server: { handlers: Record<string, Handler> } } }
  ).options.server.handlers;
  const url = "https://app.houndstack.com/email/unsubscribe?token=" + "a".repeat(64);
  const res = await handlers[method]({
    request: new Request(url, {
      method,
      headers: { "content-type": "application/json" },
      ...(method === "POST" ? { body: JSON.stringify({ token: "a".repeat(64) }) } : {}),
    }),
  });
  return { status: res.status, body: (await res.json()) as Row };
}

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-placeholder";
  h.row = { token: "a".repeat(64), email: "Pat@Example.com", used_at: null };
  h.readError = false;
  h.stateError = false;
  h.clientState = "invalid";
  h.suppressed = [];
  h.redeemCalls = 0;
  h.updates = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("a failed read on the opt-out link", () => {
  it("GET answers 500, not 404, when the token read fails", async () => {
    h.readError = true;
    expect((await call("GET")).status).toBe(500);
  });

  it("GET answers 500 when the client-token state read fails", async () => {
    h.row = null;
    h.stateError = true;
    expect((await call("GET")).status).toBe(500);
  });

  it("POST answers 500 when the token read fails, and touches nothing", async () => {
    h.readError = true;
    expect((await call("POST")).status).toBe(500);
    expect(h.redeemCalls).toBe(0);
    expect(h.updates).toBe(0);
    expect(h.suppressed).toEqual([]);
  });

  it("the same link still unsubscribes once the read works", async () => {
    h.readError = true;
    await call("POST");
    h.readError = false;
    expect(await call("POST")).toMatchObject({ status: 200, body: { success: true } });
    expect(h.suppressed).toEqual(["pat@example.com"]);
  });
});

describe("a truly bad opt-out link", () => {
  it("is still a 404 on GET and POST", async () => {
    h.row = null;
    expect((await call("GET")).status).toBe(404);
    expect((await call("POST")).status).toBe(404);
  });

  it("a spent token is still 'already unsubscribed'", async () => {
    h.row = { ...h.row!, used_at: "2026-12-01T00:00:00Z" };
    expect((await call("GET")).body).toMatchObject({ reason: "already_unsubscribed" });
  });
});
