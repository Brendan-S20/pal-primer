/* eslint-disable @typescript-eslint/no-explicit-any -- module mocks stand in for router, query and server-fn types */
// A platform page or card whose load fails shows one plain sentence, never the
// database's text (#1478). Brendan approved the approach on Dec 11: the raw
// database, Supabase or Stripe text goes to the log only.
import React, { createElement } from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const RAW = 'relation "public.platform_invoices" does not exist (42P01)';

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: any) => ({
    options,
    useParams: () => ({ id: "3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d" }),
    useSearch: () => ({}),
  }),
  Link: ({ children }: any) => children,
  useNavigate: () => vi.fn(),
  useRouter: () => ({ invalidate: vi.fn() }),
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (f: any) => f,
  createServerFn: () => {
    const b: any = { middleware: () => b, inputValidator: () => b, handler: () => vi.fn() };
    return b;
  },
  createMiddleware: () => ({ server: () => ({}) }),
  createServerOnlyFn: (f: any) => f,
}));
const failed = () => ({
  isLoading: false,
  isPending: false,
  isFetching: false,
  isError: true,
  error: new Error(RAW),
  data: undefined,
  refetch: vi.fn(),
});
vi.mock("@tanstack/react-query", () => ({
  keepPreviousData: undefined,
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useQuery: () => failed(),
  useInfiniteQuery: () => ({ ...failed(), hasNextPage: false, isFetchingNextPage: false }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));

import {
  MORE_LOAD_FAILED,
  OWNERLESS_LOAD_FAILED,
  PAGE_LOAD_FAILED,
  ROUTING_HEALTH_LOAD_FAILED,
  STRIPE_LOAD_FAILED,
  TEXTING_LOAD_FAILED,
  plainOnFailure,
} from "@/lib/admin-load-error";
import { TenantTextingCard } from "@/components/platform/TenantTextingCard";
import { TenantStripeCard } from "@/components/platform/TenantStripeCard";
import { OrgsWithoutOwnerCard } from "@/components/platform/OrgsWithoutOwnerCard";

const render = (c: any, props: any = {}) => {
  vi.stubGlobal("React", React);
  return renderToStaticMarkup(createElement(c, props));
};

afterEach(() => vi.restoreAllMocks());

describe("a platform page whose load failed", () => {
  const pages: Array<[string, () => Promise<any>, string]> = [
    ["audit", () => import("@/routes/platform.audit"), PAGE_LOAD_FAILED],
    ["health", () => import("@/routes/platform.health"), PAGE_LOAD_FAILED],
    ["jobs", () => import("@/routes/platform.jobs"), PAGE_LOAD_FAILED],
    ["revenue", () => import("@/routes/platform.revenue"), PAGE_LOAD_FAILED],
    ["overview", () => import("@/routes/platform.overview"), PAGE_LOAD_FAILED],
    ["signals", () => import("@/routes/platform.signals"), PAGE_LOAD_FAILED],
    ["users-log", () => import("@/routes/platform.users-log"), PAGE_LOAD_FAILED],
    ["directory-photos", () => import("@/routes/platform.directory-photos"), PAGE_LOAD_FAILED],
    ["directory-reviews", () => import("@/routes/platform.directory-reviews"), PAGE_LOAD_FAILED],
    ["website-submissions", () => import("@/routes/platform.website-submissions"), PAGE_LOAD_FAILED],
    ["tenants.$id", () => import("@/routes/platform.tenants.$id"), PAGE_LOAD_FAILED],
  ];
  for (const [name, load, sentence] of pages) {
    it(`${name} shows "${sentence}" and none of the database's text`, async () => {
      const { Route } = await load();
      const html = render((Route as any).options.component);
      expect(html).toContain(sentence);
      expect(html).not.toContain("platform_invoices");
      expect(html).not.toContain("42P01");
    });
  }

  it("overview names the routing health card on its own", async () => {
    const { Route } = await import("@/routes/platform.overview");
    expect(render((Route as any).options.component)).toContain(ROUTING_HEALTH_LOAD_FAILED);
  });

  it("a card that loads on its own says which card", () => {
    const id = "3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d";
    for (const [card, sentence] of [
      [render(TenantTextingCard, { orgId: id }), TEXTING_LOAD_FAILED],
      [render(TenantStripeCard, { orgId: id }), STRIPE_LOAD_FAILED],
      [render(OrgsWithoutOwnerCard), OWNERLESS_LOAD_FAILED],
    ]) {
      expect(card).toContain(sentence);
      expect(card).not.toContain("platform_invoices");
    }
  });
});

describe("the server half", () => {
  it("logs the database's text and throws the plain sentence", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      plainOnFailure("getPlatformRevenueTrend", PAGE_LOAD_FAILED, async () => {
        throw new Error(RAW);
      }),
    ).rejects.toThrow(new Error(PAGE_LOAD_FAILED));
    expect(log).toHaveBeenCalledWith("getPlatformRevenueTrend: load failed", RAW);
  });

  it("lets a redirect the router throws on purpose through untouched", async () => {
    const redirect = { isRedirect: true, to: "/login" };
    await expect(
      plainOnFailure("x", PAGE_LOAD_FAILED, async () => {
        throw redirect;
      }),
    ).rejects.toBe(redirect);
  });

  it("returns the body's value when nothing failed", async () => {
    await expect(plainOnFailure("x", PAGE_LOAD_FAILED, async () => 7)).resolves.toBe(7);
  });

  // Every loader behind the pages above runs through plainOnFailure.
  const loaders: Array<[string, string]> = [
    ["src/lib/platform.functions.ts", "getPlatformAudit"],
    ["src/lib/platform.functions.ts", "getPlatformHealth"],
    ["src/lib/platform.functions.ts", "getPlatformRevenueTrend"],
    ["src/lib/platform-overview.functions.ts", "getPlatformOverview"],
    ["src/lib/platform-overview.functions.ts", "getRoutingHealth"],
    ["src/lib/platform-jobs.functions.ts", "getPlatformJobs"],
    ["src/lib/platform-signals.functions.ts", "getFranchiseSignals"],
    ["src/lib/platform-user-log.functions.ts", "getPlatformUserLog"],
    ["src/lib/platform-website-submissions.functions.ts", "listWebsiteSubmissions"],
    ["src/lib/platform-tenant.functions.ts", "getTenantDetail"],
    ["src/lib/platform-tenant-texting.functions.ts", "getTenantTexting"],
    ["src/lib/platform-tenant-stripe.functions.ts", "getTenantStripe"],
    ["src/lib/platform-owners.functions.ts", "getOrgsWithoutOwner"],
    ["src/lib/directory-photos.functions.ts", "listDirectoryPhotoQueue"],
    ["src/lib/directory-reviews.functions.ts", "listDirectoryReviewQueue"],
  ];
  for (const [file, name] of loaders) {
    it(`${name} logs and throws a sentence`, () => {
      const src = readFileSync(file, "utf8");
      const start = src.indexOf(`export const ${name} =`);
      expect(start).toBeGreaterThan(-1);
      const next = src.indexOf("export const ", start + 1);
      const body = src.slice(start, next === -1 ? undefined : next);
      expect(body).toContain(`plainOnFailure("${name}"`);
    });
  }

  it("the more-entries sentence is plain too", () => {
    expect(MORE_LOAD_FAILED).toBe("More entries could not load. Try again.");
  });
});
