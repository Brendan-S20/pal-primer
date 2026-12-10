// An unsubscribe that fails can be tried again (#1280).
//
// The address-wide link (email_unsubscribe_tokens) did two writes in this
// order: mark the token used, then add the address to suppressed_emails. When
// the second write failed, the person saw an error, but the token was already
// spent. Pressing Unsubscribe again then answered "You're already
// unsubscribed", and the address was never suppressed, so the mail kept coming.
//
// Now the address is suppressed first (an upsert, safe to repeat) and the
// token is marked used only after that. A failure leaves the token unused, so
// a second press does the whole thing again.
//
// Driven through the shipped POST handler with a fake Supabase client.

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  token: { token: "a".repeat(64), email: "Pat@Example.com", used_at: null as string | null },
  suppressed: [] as string[],
  failSuppressOnce: false,
  failMarkOnce: false,
}));

function tokensTable() {
  let patch: Row | null = null;
  // The update: fails once when asked to, and only ever spends an unused token.
  const mark = () => {
    if (h.failMarkOnce) {
      h.failMarkOnce = false;
      return { data: null, error: { code: "57014", message: "timeout" } };
    }
    if (h.token.used_at !== null) return { data: null, error: null };
    h.token.used_at = String(patch?.used_at);
    return { data: { ...h.token }, error: null };
  };
  const q = {
    select: () => q,
    eq: () => q,
    is: () => q,
    update: (p: Row) => {
      patch = p;
      return q;
    },
    maybeSingle: async () => (patch ? mark() : { data: { ...h.token }, error: null }),
    then: (resolve: (v: unknown) => void) => resolve(mark()),
  };
  return q;
}

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: (table: string) => {
      if (table === "email_unsubscribe_tokens") return tokensTable();
      if (table === "suppressed_emails")
        return {
          upsert: async (row: Row) => {
            if (h.failSuppressOnce) {
              h.failSuppressOnce = false;
              return { error: { code: "57014", message: "timeout" } };
            }
            if (!h.suppressed.includes(String(row.email))) h.suppressed.push(String(row.email));
            return { error: null };
          },
        };
      throw new Error(`unexpected table ${table}`);
    },
    rpc: async () => ({ data: null, error: null }),
  }),
}));

async function press(): Promise<Row> {
  const mod = await import("@/routes/email/unsubscribe");
  const POST = (
    mod.Route as unknown as {
      options: { server: { handlers: { POST: (ctx: { request: Request }) => Promise<Response> } } };
    }
  ).options.server.handlers.POST;
  const res = await POST({
    request: new Request("https://app.houndstack.com/email/unsubscribe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: h.token.token }),
    }),
  });
  return { status: res.status, ...((await res.json()) as Row) };
}

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-placeholder";
  h.token.used_at = null;
  h.suppressed = [];
  h.failSuppressOnce = false;
  h.failMarkOnce = false;
});

describe("an address-wide unsubscribe", () => {
  it("suppresses the address and spends the token", async () => {
    expect(await press()).toMatchObject({ status: 200, success: true });
    expect(h.suppressed).toEqual(["pat@example.com"]);
    expect(h.token.used_at).not.toBeNull();
  });

  it("leaves the token unused when suppressing fails, so a second press works", async () => {
    h.failSuppressOnce = true;
    expect(await press()).toMatchObject({ status: 500 });
    expect(h.suppressed).toEqual([]);
    expect(h.token.used_at).toBeNull();

    expect(await press()).toMatchObject({ status: 200, success: true });
    expect(h.suppressed).toEqual(["pat@example.com"]);
  });

  it("never says 'already unsubscribed' about an address that was not suppressed", async () => {
    h.failSuppressOnce = true;
    await press();
    const again = await press();
    expect(again.reason).not.toBe("already_unsubscribed");
  });

  it("has already suppressed the address if marking the token fails", async () => {
    h.failMarkOnce = true;
    expect(await press()).toMatchObject({ status: 500 });
    expect(h.suppressed).toEqual(["pat@example.com"]);
    expect(await press()).toMatchObject({ status: 200, success: true });
    expect(h.suppressed).toEqual(["pat@example.com"]);
  });

  it("still answers 'already unsubscribed' for a spent token", async () => {
    h.token.used_at = "2026-12-01T00:00:00Z";
    expect(await press()).toMatchObject({ success: false, reason: "already_unsubscribed" });
  });
});
