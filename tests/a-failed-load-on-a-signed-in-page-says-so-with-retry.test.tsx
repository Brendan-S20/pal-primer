/* eslint-disable @typescript-eslint/no-explicit-any -- module mocks stand in for router, query and server-fn types */
// A signed-in page whose read failed says "Couldn't load …" with a Retry. It
// does not print the server's text ("PGRST301: JWT expired") on the page.
import React, { createElement } from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: any) => ({
    options,
    useParams: () => ({ campaignId: "c1" }),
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
  keepPreviousData: undefined,
  useQueryClient: () => ({ invalidateQueries: vi.fn(), removeQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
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

const pages: [string, string][] = [
  ["campaigns.index", "your campaigns"],
  ["campaigns.new", "your sending address"],
  ["campaigns.$campaignId", "this campaign"],
  ["review", "the review list"],
  ["disputes", "your disputes"],
  ["training-packages", "training packages"],
];

describe("a signed-in page whose load failed", () => {
  it.each(pages)(
    "%s: says Couldn't load %s, with Retry, not the server text",
    async (file, what) => {
      vi.stubGlobal("React", React);
      const { Route } = (await import(`@/routes/_authenticated/${file}.tsx`)) as any;
      const html = renderToStaticMarkup(createElement(Route.options.component));
      expect(html).toContain(`Couldn&#x27;t load ${what}.`);
      expect(html).toContain("Retry");
      expect(html).not.toContain("JWT");
    },
  );
});

// The rest sit deeper (inside tabs, dialogs, cards); each spot is checked in
// source: the raw message is gone and LoadError names what failed.
const spots: [string, RegExp, string][] = [
  [
    "src/routes/_authenticated/campaigns.$campaignId.tsx",
    /\(preview\.error as Error\)\.message/,
    "the email that was sent",
  ],
  ["src/routes/_authenticated/expenses.tsx", /Expenses could not be loaded: \{/, "your expenses"],
  ["src/routes/_authenticated/pricing-drift.tsx", /could not be built: \{/, "this report"],
  [
    "src/routes/_authenticated/settings.accounting.tsx",
    /\(choices\.error as Error\)/,
    "your QuickBooks lists",
  ],
  [
    "src/components/BusinessAdvisor.tsx",
    /\(metricsQ\.error as Error\)\.message/,
    "your numbers for these days",
  ],
  ["src/components/FranchiseLocationInvites.tsx", /\(q\.error as Error\)\.message/, "invitations"],
  ["src/components/PaymentRouting.tsx", /\(q\.error as Error\)\.message/, "payment routing"],
  ["src/components/CalendarFeedCard.tsx", /\(q\.error as Error\)\.message/, "your calendar feed"],
  ["src/components/ClientSearchPicker.tsx", /\(results\.error as Error\)\.message/, "clients"],
  [
    "src/components/clients/TrainingPackagesSection.tsx",
    /options\.error\)\?\.message/,
    "training packages",
  ],
  [
    "src/components/client-detail/PlanWalker.tsx",
    /\(q\.error as Error\)\.message/,
    "this plan's walker",
  ],
  ["src/components/client-detail/PetVaccines.tsx", /records\.error\.message/, "vaccine records"],
  ["src/components/campaigns/CampaignEditor.tsx", /\{error\.message\}/, "who this reaches"],
];

describe("deeper load failures", () => {
  it.each(spots)("%s: no raw message; LoadError with a Retry", (file, raw, what) => {
    const src = readFileSync(file, "utf8");
    expect(src).not.toMatch(raw);
    expect(src).toContain(`<LoadError`);
    expect(src).toMatch(new RegExp(`what="${what.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
    expect(src).toMatch(/onRetry=/);
  });
});
