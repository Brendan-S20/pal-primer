/* eslint-disable @typescript-eslint/no-explicit-any -- module mocks stand in for router, query and server-fn types */
// Leads, quotes and an invoice whose load failed say so with a Retry. They do
// not read "No leads yet", print the server's text, or say "Not found."
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ q: {} as any }));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: any) => ({
    options,
    useParams: () => ({ invoiceId: "i1", quoteId: "q1" }),
    useSearch: () => ({}),
  }),
  Link: ({ children }: any) => children,
  useNavigate: () => vi.fn(),
  useRouter: () => ({}),
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (f: any) => f,
  createServerFn: () => {
    const b: any = { middleware: () => b, inputValidator: () => b, handler: () => vi.fn() };
    return b;
  },
  createMiddleware: () => ({ server: () => ({}) }),
  createServerOnlyFn: (f: any) => f,
  createIsomorphicFn: () => ({ server: () => ({ client: (f: any) => f }) }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useQuery: ({ queryKey }: any) =>
    queryKey[0] === "leads" || queryKey[0] === "quotes" || queryKey[0] === "invoice"
      ? state.q
      : { isLoading: false, isError: false, isFetching: false, data: undefined, refetch: vi.fn() },
}));

import { Route as LeadsRoute } from "@/routes/_authenticated/leads";
import { Route as QuotesRoute } from "@/routes/_authenticated/quotes.index";
import { Route as InvoiceRoute } from "@/routes/_authenticated/invoices.$invoiceId";

const failed = () => ({
  isLoading: false,
  isError: true,
  isFetching: false,
  data: undefined,
  error: new Error("PGRST301: JWT expired"),
  refetch: vi.fn(),
});

function render(route: any) {
  vi.stubGlobal("React", React);
  state.q = failed();
  return renderToStaticMarkup(createElement(route.options.component));
}

describe("a failed load on the money pages", () => {
  it("leads: a Retry, not 'No leads yet'", () => {
    const html = render(LeadsRoute);
    expect(html).toContain("Couldn&#x27;t load your leads.");
    expect(html).toContain("Retry");
    expect(html).not.toContain("No leads yet");
  });
  it("quotes: a Retry, not the server's text", () => {
    const html = render(QuotesRoute);
    expect(html).toContain("Couldn&#x27;t load your quotes.");
    expect(html).not.toContain("JWT");
  });
  it("invoice: a Retry, not 'Not found.'", () => {
    const html = render(InvoiceRoute);
    expect(html).toContain("Couldn&#x27;t load this invoice.");
    expect(html).not.toContain("Not found");
  });
});

describe("Payments settings cards", () => {
  it("say the load failed instead of vanishing", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/routes/_authenticated/payments.tsx", "utf8");
    expect(src).toContain('what="tip settings"');
    expect(src).toContain('what="card fee settings"');
    expect(src.indexOf('what="tip settings"')).toBeLessThan(
      src.indexOf("if (!q.data) return null"),
    );
    expect(src.indexOf('what="card fee settings"')).toBeLessThan(
      src.indexOf("if (!s) return null"),
    );
  });
});
