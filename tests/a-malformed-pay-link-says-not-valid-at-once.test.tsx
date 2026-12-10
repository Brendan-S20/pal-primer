// @vitest-environment happy-dom
//
// /pay/i/abc stayed on "Loading invoice…" for about ten seconds: the server
// refuses a token that isn't a UUID before it reads anything, and the page's
// query retried that refusal three times with backoff before it said the link
// isn't valid. A token the server would refuse unread can never be an invoice,
// so the page says so at once and asks nothing. A UUID token is looked up
// exactly as before, and a failed lookup of one still says "couldn't load"
// (#1209).

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  token: "abc",
  getInvoice: vi.fn(),
  getRefund: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opts: Record<string, unknown>) => ({
    options: opts,
    useParams: () => ({ token: h.token }),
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

const GOOD = "3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

let root: Root | undefined;
let container: HTMLDivElement | undefined;

async function open(token: string, lookup: "missing" | "fails" = "missing") {
  h.token = token;
  h.getInvoice.mockReset();
  h.getRefund.mockReset();
  // The server's own validator: a token that isn't a UUID throws, it does not answer.
  h.getInvoice.mockImplementation(async ({ data }: { data: { token: string } }) => {
    if (!UUID.test(data.token)) throw new Error("Invalid input");
    if (lookup === "fails") throw new Error("Failed to fetch");
    return { found: false };
  });
  h.getRefund.mockResolvedValue({ found: false });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  // Default retry, as the app's, except where a test turns it off to see the
  // settled error state without waiting on backoff timers.
  const client = new QueryClient(
    lookup === "fails" ? { defaultOptions: { queries: { retry: false } } } : undefined,
  );
  await act(async () =>
    root!.render(createElement(QueryClientProvider, { client }, createElement(PayPage))),
  );
  // Give the page half a second of real time to settle. react-query delivers
  // its updates on a zero-delay timer, so counting microtasks is not enough;
  // its first retry waits a full second, so a page still retrying a refused
  // lookup is still on "Loading invoice…" when this returns.
  const until = Date.now() + 500;
  while (Date.now() < until && container.textContent?.includes("Loading invoice"))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

describe("a pay link whose token can't be an invoice", () => {
  for (const token of ["abc", "not-a-token", GOOD.slice(0, -1), `${GOOD}x`]) {
    it(`says the link isn't valid without waiting on retries (${token})`, async () => {
      await open(token);
      expect(container!.textContent).not.toContain("Loading invoice");
      expect(container!.textContent).toContain("This payment link isn't valid");
      expect(h.getInvoice).not.toHaveBeenCalled();
    });
  }
});

describe("a pay link with a UUID token", () => {
  it("is still looked up", async () => {
    await open(GOOD);
    expect(h.getInvoice).toHaveBeenCalledTimes(1);
    expect(h.getInvoice).toHaveBeenCalledWith({ data: { token: GOOD } });
    expect(container!.textContent).toContain("This payment link isn't valid");
  });

  it("still says it couldn't load when the lookup fails (#1209)", async () => {
    await open(GOOD, "fails");
    expect(h.getInvoice).toHaveBeenCalledTimes(1);
    expect(container!.textContent).toContain("We couldn't load this invoice");
    expect(container!.textContent).not.toContain("isn't valid");
  });
});
