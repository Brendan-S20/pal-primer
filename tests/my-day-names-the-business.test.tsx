/* eslint-disable @typescript-eslint/no-explicit-any -- same module mocks as the Arabic My Day test */
// A technician who has just joined lands on My Day (#1174). Nothing on the
// page named the business they joined; only their own name showed, and only
// when previewing. It now names it, from the org read the shell already made
// (useMyRole reads the ["my-org"] cache), as text, never as markup.

import { describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const DAY = "2026-10-06";

vi.mock("@tanstack/react-start", () => ({
  createServerOnlyFn: (fn: unknown) => fn,
  useServerFn: (f: unknown) => f,
  createServerFn: () => {
    const chain: any = () => chain;
    chain.validator = () => chain;
    chain.inputValidator = () => chain;
    chain.middleware = () => chain;
    chain.handler = () => chain;
    return chain;
  },
  createMiddleware: () => {
    const chain: any = {};
    chain.server = () => chain;
    chain.client = () => chain;
    chain.middleware = () => chain;
    return chain;
  },
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opts: Record<string, unknown>) => ({
    options: opts,
    useSearch: () => ({}),
    useNavigate: () => () => {},
  }),
  Link: ({ children, to, ...rest }: { children?: ReactNode; to?: string }) =>
    createElement("a", { href: to, ...rest }, children),
  useNavigate: () => () => {},
  useRouterState: () => ({ location: { pathname: "/my-day" } }),
}));
vi.mock("@/hooks/useOrgToday", () => ({
  useOrgToday: () => DAY,
  useOrgTimezone: () => "America/Chicago",
}));
vi.mock("@/hooks/useMyRole", () => ({
  useMyRole: () => ({
    role: "tech",
    orgId: "org-1",
    orgName: "Bark & <b>Bright</b> Pet Care",
    loading: false,
  }),
  usePermissions: () => ({ can: () => false }),
  canAccess: () => true,
}));
vi.mock("@/components/ui/sidebar", () => ({
  useSidebar: () => ({ docksFrom: "lg-mouse", isMobile: true, state: "expanded" }),
}));

import i18n from "@/lib/i18n";
import { Route } from "@/routes/_authenticated/my-day";

function render() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(["my-day", DAY, ""], {
    staff: { id: "s-1", display_name: "QA Member", organization_id: "org-1" },
    previewing: false,
    visits: [],
  });
  const MyDay = (Route as unknown as { options: { component: () => ReactNode } }).options.component;
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client: qc }, createElement(MyDay)),
  );
}

describe("My Day names the business", () => {
  it("shows the business the technician joined, escaped", async () => {
    await i18n.changeLanguage("en");
    const html = render();
    expect(html).toContain('data-testid="my-day-business"');
    expect(html).toContain("Bark &amp; &lt;b&gt;Bright&lt;/b&gt; Pet Care");
    expect(html).not.toContain("<b>Bright</b>");
  });
});
