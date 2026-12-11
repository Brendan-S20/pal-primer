/* eslint-disable @typescript-eslint/no-explicit-any */
// Saving or paying with a card in the portal: a failed clients read is not
// "Client not found" or "No saved card on file" (#1437). The read's error was
// dropped, so an outage told a customer who owes money to re-add a card that
// was fine. It now throws the portal's fallback sentence. A client who truly
// has no card keeps "No saved card on file".

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  clientError: false,
  client: null as null | Record<string, unknown>,
  invoiceReads: 0,
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (d: any) => d;
    const b: any = {
      middleware: () => b,
      inputValidator: (v: any) => ((validate = v), b),
      handler:
        (fn: any) =>
        async (opts: any = {}) =>
          fn({ data: validate(opts.data) }),
    };
    return b;
  },
}));
vi.mock("@/lib/portal-auth.server", () => ({
  requirePortalSession: async () => ({ clientId: "c-1", organizationId: "o-1", preview: false }),
  assertNotPreview: () => {},
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from(table: string) {
      const q: any = {
        select: () => q,
        eq: () => q,
        single: async () =>
          table === "clients"
            ? h.clientError
              ? { data: null, error: { message: "canceling statement due to statement timeout" } }
              : { data: h.client, error: null }
            : ((h.invoiceReads += 1), { data: null, error: null }),
        maybeSingle: async () => ((h.invoiceReads += 1), { data: null, error: null }),
      };
      return q;
    },
  },
}));

import { PORTAL_FALLBACK_MESSAGE } from "@/lib/portal-error";
import {
  portalCreateInvoicePaymentIntent,
  portalCreateSetupIntent,
  portalPayInvoiceWithSavedCard,
} from "@/lib/portal.functions";

const TOKEN = "11111111-1111-4111-8111-111111111111";
const INVOICE = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  h.clientError = false;
  h.client = { id: "c-1", stripe_customer_id: null, default_payment_method_id: null };
  h.invoiceReads = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("a failed clients read in the portal", () => {
  it("setting up a card throws the fallback, not 'Client not found'", async () => {
    h.clientError = true;
    await expect((portalCreateSetupIntent as any)({ data: { token: TOKEN } })).rejects.toThrow(
      PORTAL_FALLBACK_MESSAGE,
    );
  });

  it("paying with the saved card throws the fallback, not 'No saved card on file'", async () => {
    h.clientError = true;
    await expect(
      (portalPayInvoiceWithSavedCard as any)({ data: { token: TOKEN, invoiceId: INVOICE } }),
    ).rejects.toThrow(PORTAL_FALLBACK_MESSAGE);
    expect(h.invoiceReads).toBe(0);
  });

  it("a client with no saved card still reads 'No saved card on file'", async () => {
    await expect(
      (portalPayInvoiceWithSavedCard as any)({ data: { token: TOKEN, invoiceId: INVOICE } }),
    ).rejects.toThrow("No saved card on file");
  });
});

describe("paying an invoice inline", () => {
  it("never answers 'Client not found' for a failed read (source check)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/lib/portal.functions.ts", "utf8");
    const after = src.slice(src.indexOf("export const portalCreateInvoicePaymentIntent"));
    const at = after.indexOf('throw new Error("Client not found")');
    expect(at).toBeGreaterThan(-1);
    expect(after.slice(Math.max(0, at - 220), at)).toMatch(/portalFailure\(/);
    void portalCreateInvoicePaymentIntent;
  });
});
