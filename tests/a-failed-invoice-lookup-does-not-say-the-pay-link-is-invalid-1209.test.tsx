/* eslint-disable @typescript-eslint/no-explicit-any -- module mocks stand in for router, query and server-fn types */
// A failed invoice lookup does not say the pay link is invalid (#1209).
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  token: "",
  invoice: {} as { data?: unknown; isError: boolean },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: any) => ({
    options,
    useParams: () => ({ token: state.token }),
  }),
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (f: any) => f,
  createServerFn: () => {
    const b: any = { middleware: () => b, inputValidator: () => b, handler: () => vi.fn() };
    return b;
  },
  createMiddleware: () => ({ server: () => ({}) }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({}),
  useQuery: ({ queryKey }: any) =>
    queryKey[0] === "public-invoice"
      ? { isLoading: false, ...state.invoice }
      : { isPending: true, isError: false },
}));

import { Route } from "@/routes/pay.i.$token";

const GOOD = "3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d";

function render(token: string, invoice: typeof state.invoice) {
  vi.stubGlobal("React", React);
  state.token = token;
  state.invoice = invoice;
  return renderToStaticMarkup(createElement((Route as any).options.component));
}

describe("the pay page when the lookup fails", () => {
  it("says it couldn't load, and doesn't send the customer for a new link", () => {
    const html = render(GOOD, { isError: true });
    expect(html).toContain('role="alert"');
    expect(html).toContain("reload this page to try again");
    expect(html).not.toContain("valid");
    expect(html).not.toContain("new link");
  });

  it("still says the link isn't valid when the server finds no invoice", () => {
    const html = render(GOOD, { isError: false, data: { found: false } });
    expect(html).toContain("This payment link isn&#x27;t valid");
  });

  it("still says the link isn't valid for a token the server always refuses", () => {
    const html = render("not-a-token", { isError: true });
    expect(html).toContain("This payment link isn&#x27;t valid");
  });
});
