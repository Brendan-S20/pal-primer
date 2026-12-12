// @vitest-environment happy-dom
//
// The invoice pay page let a long unbroken business name, client name, invoice
// number or line description (a pasted web address, say) push the page wider
// than a 390 px phone, so the customer had to scroll sideways to read the
// amount. The quote page already wraps these; the pay page now does too. There
// is no layout engine here, so this checks the wrapping classes are on the
// elements that hold customer-supplied text.

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LONG = "x".repeat(80);
const GOOD = "3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d";

const h = vi.hoisted(() => ({ getInvoice: vi.fn(), getRefund: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opts: Record<string, unknown>) => ({
    options: opts,
    useParams: () => ({ token: "3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d" }),
  }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/invoices.functions", () => ({
  getPublicInvoice: (a: unknown) => h.getInvoice(a),
  createPublicInvoicePaymentIntent: async () => {
    throw new Error("not used");
  },
}));
vi.mock("@/lib/public-invoice-refund.functions", () => ({
  getPublicInvoiceRefund: (a: unknown) => h.getRefund(a),
}));

const { Route } = await import("@/routes/pay.i.$token");
const PayPage = (Route as unknown as { options: { component: () => ReactNode } }).options.component;

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

describe("pay page at 390 px", () => {
  it("wraps long unbroken names, number and descriptions", async () => {
    h.getRefund.mockResolvedValue({ found: false });
    h.getInvoice.mockResolvedValue({
      found: true,
      invoice: {
        id: GOOD,
        label: LONG,
        status: "paid",
        currency: "usd",
        subtotalCents: 1000,
        taxCents: 0,
        taxRateBps: 0,
        taxLabel: null,
        totalCents: 1000,
        creditAppliedCents: 0,
        amountPaidCents: 1000,
        amountDueCents: 0,
        periodStart: null,
        periodEnd: null,
        issuedAt: null,
        paidAt: null,
        dueOn: null,
      },
      orgName: LONG,
      orgTimezone: null,
      clientName: LONG,
      items: [
        { id: "1", description: LONG, amountCents: 1000, quantity: 1, unitAmountCents: null },
      ],
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () =>
      root!.render(createElement(QueryClientProvider, { client }, createElement(PayPage))),
    );
    for (let i = 0; i < 20 && container.textContent?.includes("Loading invoice"); i++)
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10));
      });

    const holders = [...container.querySelectorAll("p, td")].filter(
      (el) => el.childNodes.length > 0 && [...el.childNodes].some((n) => n.textContent === LONG),
    );
    // org name, invoice number, client name, line description
    expect(holders.length).toBe(4);
    for (const el of holders) {
      const cls = el.getAttribute("class") ?? "";
      expect(cls, el.outerHTML).toMatch(/break-words|break-all|overflow-wrap:anywhere/);
    }
  });
});
