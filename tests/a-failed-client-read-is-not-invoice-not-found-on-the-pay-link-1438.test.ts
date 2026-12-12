/* eslint-disable @typescript-eslint/no-explicit-any */
// /pay/i/:token: a failed clients read is not "Invoice not found" (#1438).
// createPublicInvoicePaymentIntent dropped the read's error, so an outage
// looked like a missing invoice. It now throws the portal's fallback sentence
// (database text stays in the log). A truly missing row keeps its message.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { PORTAL_FALLBACK_MESSAGE } from "@/lib/portal-error";

const DB_ERROR = { message: "canceling statement due to statement timeout" };
const h = vi.hoisted(() => ({ client: "error" as "error" | "missing" }));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (d: any) => d;
    const b: any = {
      middleware: () => b,
      inputValidator: (v: any) => ((validate = v), b),
      handler: (fn: any) => async (opts: any) => fn({ data: validate(opts.data) }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/authz.server", () => ({ requirePermission: async () => ({}) }));
vi.mock("@/lib/stay-payment.server", () => ({
  stayInvoicePaymentTypes: async () => ["card"],
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from(table: string) {
      const q: any = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => {
          if (table === "clients")
            return h.client === "error"
              ? { data: null, error: DB_ERROR }
              : { data: null, error: null };
          return {
            data:
              table === "invoices"
                ? {
                    id: "inv-1",
                    organization_id: "org-1",
                    client_id: "c-1",
                    status: "open",
                    total_cents: 5000,
                    amount_paid_cents: 0,
                    credit_applied_cents: 0,
                    stripe_payment_intent_id: null,
                    stripe_checkout_session_id: null,
                  }
                : { tips_enabled: false },
            error: null,
          };
        },
      };
      return q;
    },
  },
}));

import { createPublicInvoicePaymentIntent } from "@/lib/invoices.functions";

const TOKEN = "11111111-1111-4111-8111-111111111111";
const call = () => (createPublicInvoicePaymentIntent as any)({ data: { token: TOKEN } });

beforeEach(() => {
  process.env.STRIPE_CONNECT_PUBLISHABLE_KEY = "pk_test_x";
  h.client = "error";
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the pay link's client read", () => {
  it("throws the portal sentence, not 'Invoice not found', when the read fails", async () => {
    await expect(call()).rejects.toThrow(PORTAL_FALLBACK_MESSAGE);
  });

  it("keeps 'Invoice not found' for a client row that is really missing", async () => {
    h.client = "missing";
    await expect(call()).rejects.toThrow("Invoice not found");
  });

  it("keeps the database's words out of the error", async () => {
    await expect(call()).rejects.not.toThrow(/statement timeout/);
  });
});
