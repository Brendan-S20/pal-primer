/* eslint-disable @typescript-eslint/no-explicit-any -- module mocks stand in for router, query and server-fn types */
// A failed directory profile lookup does not say the business isn't listed
// (#1426 profile page, #1427 quote page). A null result still does.
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  profile: {} as { data?: unknown; isError: boolean; isLoading?: boolean },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: any) => ({
    options,
    useParams: () => ({ slug: "acme" }),
    useSearch: () => ({}),
    useLoaderData: () => ({ profile: null, reviews: null }),
  }),
  Link: ({ children }: any) => createElement("a", null, children),
  notFound: () => new Error("notFound"),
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
    queryKey[0] === "directory-profile"
      ? { isLoading: false, ...state.profile }
      : { isLoading: false, isError: false, data: [] },
}));

import { Route as ProfileRoute } from "@/routes/pros.$slug.index";
import { Route as QuoteRoute } from "@/routes/pros.$slug.quote";

function render(route: any, profile: typeof state.profile) {
  vi.stubGlobal("React", React);
  state.profile = profile;
  return renderToStaticMarkup(createElement(route.options.component));
}

describe.each([
  ["profile page (#1426)", ProfileRoute],
  ["quote page (#1427)", QuoteRoute],
])("the %s when the lookup fails", (_name, route) => {
  it("says the page didn't load, not that the business isn't listed", () => {
    const html = render(route, { isError: true });
    expect(html).toContain("This page didn&#x27;t load.");
    expect(html).toContain("Check your connection and try again.");
    expect(html).not.toContain("isn&#x27;t listed");
  });

  it("still says the business isn't listed for a null result", () => {
    const html = render(route, { isError: false, data: null });
    expect(html).toContain("This business isn&#x27;t listed");
    expect(html).not.toContain("didn&#x27;t load");
  });
});
