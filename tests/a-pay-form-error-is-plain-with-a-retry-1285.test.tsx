/* eslint-disable @typescript-eslint/no-explicit-any -- module mocks stand in for router, query and server-fn types */
// A payment that can't start shows a plain sentence and a retry, never the server's text (#1285).
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  token: "",
  intent: {} as { error?: unknown; isError: boolean },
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
      ? {
          isLoading: false,
          isError: false,
          data: {
            found: true,
            amountRefundedCents: 0,
            invoice: {
              status: "open",
              totalCents: 5000,
              amountDueCents: 5000,
              amountPaidCents: 0,
              currency: "usd",
            },
            items: [],
          },
        }
      : { isPending: false, isFetching: false, refetch: vi.fn(), ...state.intent },
}));

import { Route } from "@/routes/pay.i.$token";

const GOOD = "3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d";

describe("the pay form when payment can't start", () => {
  it("shows a plain sentence and a Try again button, not the server's text", () => {
    vi.stubGlobal("React", React);
    state.token = GOOD;
    state.intent = { isError: true, error: new Error("Payments not configured") };
    const html = renderToStaticMarkup(createElement((Route as any).options.component));
    expect(html).toContain("Could not start payment.");
    expect(html).toContain("Try again");
    expect(html).not.toContain("Payments not configured");
  });
});
