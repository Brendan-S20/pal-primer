/* eslint-disable @typescript-eslint/no-explicit-any -- module mocks stand in for query and router types */
// #1357 spots 2 and 3 (English pages, so the shared LoadError covers them):
// a failed read is not an empty state. Revenue by service keeps its card's
// place with "Couldn't load revenue by service."; the Inbox says "Couldn't
// load ..." with Retry in each section whose read failed, and the header does
// not claim "Nothing is waiting on you right now."
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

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
  useQuery: () => ({
    isLoading: false,
    isPending: false,
    isError: true,
    isFetching: false,
    data: undefined,
    error: new Error("PGRST301: JWT expired"),
    refetch: vi.fn(),
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (o: any) => o,
  Link: ({ children }: any) => createElement("a", null, children),
}));
vi.mock("@/hooks/useMyRole", () => ({
  useMyRole: () => ({ role: "owner" }),
  canAccess: () => true,
}));

describe("failed reads that used to read as empty", () => {
  it("Revenue by service says Couldn't load, with Retry, instead of vanishing", async () => {
    vi.stubGlobal("React", React);
    const { RevenueByServiceCard } = await import("@/components/reports/RevenueByServiceCard");
    const html = renderToStaticMarkup(
      createElement(RevenueByServiceCard, { from: "2026-12-01", to: "2026-12-10" }),
    );
    expect(html).toContain("Couldn&#x27;t load revenue by service.");
    expect(html).toContain("Retry");
    expect(html).not.toContain("JWT");
  });

  it("Inbox: every failed section says so, and the header does not say nothing is waiting", async () => {
    vi.stubGlobal("React", React);
    const mod: any = await import("@/routes/_authenticated/inbox");
    const Page = mod.Route.component;
    const html = renderToStaticMarkup(createElement(Page));
    expect(html).toContain("Couldn&#x27;t load your texts.");
    expect(html).toContain("Couldn&#x27;t load your alerts.");
    expect(html).toContain("Retry");
    expect(html).not.toContain("Nothing is waiting on you right now.");
    expect(html).not.toContain("Every conversation has had a reply.");
    expect(html).not.toContain("You&#x27;re caught up on alerts.");
    expect(html).not.toContain("JWT");
  });
});
