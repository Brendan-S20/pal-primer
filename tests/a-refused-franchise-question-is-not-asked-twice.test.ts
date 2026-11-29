// #900: below Enterprise, getShellParts asked the franchise question, was
// refused on the plan, and dropped the refusal. A dropped part reads as "never
// asked", so the sidebar sent getFranchiseContext, which checked the caller
// again (user_roles and access_turned_off()) to be refused again.
//
// What is pinned here:
//   * the plan refusal travels back with the parts, and nothing else does;
//   * the sidebar's entry fails with that refusal and sends no call of its own;
//   * a sidebar that appears after the refusal arrived sends none either;
//   * any other failure is still left for the component to ask about.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { askAgainOnMount, isPlanUpgradeRequiredError } from "@/lib/entitlements";
import { PlanUpgradeRequiredError } from "@/lib/entitlements.server";
import type { AuthedContext } from "@/lib/server-fn-context";
import type { ShellAnswer } from "@/lib/shell-context.functions";

const franchise = vi.hoisted(() => vi.fn());
const part = vi.hoisted(() => () => Promise.resolve({}));

vi.mock("@tanstack/react-start", () => ({
  createServerOnlyFn: (fn: unknown) => fn,
  createServerFn: () => {
    const builder = { middleware: () => builder, handler: (fn: unknown) => fn };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));
vi.mock("@/lib/org.functions", () => ({ loadMyOrg: part, getMyOrg: part }));
vi.mock("@/lib/account-lock.functions", () => ({ loadAccountLock: part }));
vi.mock("@/lib/franchise.functions", () => ({ loadFranchiseContext: franchise }));
vi.mock("@/lib/profile.functions", () => ({ loadMyProfile: part }));
vi.mock("@/lib/org-features.functions", () => ({ loadMyOrgFeatures: part }));
vi.mock("@/lib/trial.functions", () => ({ loadTrialState: part }));
vi.mock("@/lib/billing.functions", () => ({ loadBillingBannerStatus: part }));
vi.mock("@/lib/announcements-viewer.functions", () => ({ loadActiveAnnouncements: part }));
vi.mock("@/lib/onboarding.functions", () => ({ loadOnboardingStatus: part }));
vi.mock("@/lib/review-queue.functions", () => ({ loadReviewQueueCount: part }));
vi.mock("@/lib/platform.functions", () => ({ loadPlatformContext: part }));
vi.mock("@/lib/notifications-center.functions", () => ({ loadMyNotifications: part }));
vi.mock("@/lib/routing-runs.functions", () => ({ loadMyRoutingRuns: part }));
vi.mock("@/lib/time-clock.functions", () => ({ loadMyClock: part }));
vi.mock("@/lib/client-texting.functions", () => ({ loadClientTextingAvailability: part }));
vi.mock("@/lib/authz.server", () => ({ callerRoleOrNull: async () => "owner" }));
vi.mock("@/lib/caller-lookup.server", () => ({ shareCallerLookups: () => {} }));
vi.mock("@/components/TimeClock", () => ({ MY_CLOCK_QUERY_KEY: ["my-day", "clock"] }));
vi.mock("@/hooks/useRoutingRuns", () => ({ ROUTING_RUNS_KEY: ["routing-runs", "mine"] }));

import { loadShellPartsForCaller } from "@/lib/shell-context.functions";
import { resetShellContextForTests, seedShellContext, SHELL_PART_KEYS } from "@/lib/shell-context";

const context = { supabase: {}, userId: "user-1" } as AuthedContext;
const org = { organization: { id: "org-1", role: "owner" } } as ShellAnswer["org"];
const lock: ShellAnswer["lock"] = { locked: false, canChoosePlan: true };
const refusal = () => new PlanUpgradeRequiredError("franchise_structure", "launch");

beforeEach(() => {
  resetShellContextForTests();
  franchise.mockReset();
});

describe("the franchise plan refusal (#900)", () => {
  it("comes back with the parts, with no franchise data", async () => {
    franchise.mockRejectedValue(refusal());
    const parts = await loadShellPartsForCaller(context);
    expect(parts.franchiseRefusal).toBe(refusal().message);
    expect(parts).not.toHaveProperty("franchise");
  });

  it.each(["Not authorized", "connection reset", "No organization for user"])(
    "is not made of any other failure: %s",
    async (message) => {
      franchise.mockRejectedValue(new Error(message));
      const parts = await loadShellPartsForCaller(context);
      expect(parts).not.toHaveProperty("franchiseRefusal");
      expect(parts).not.toHaveProperty("franchise");
    },
  );

  it("fails the sidebar's entry without a second call", async () => {
    // The app's default retries; the refusal must not be retried either.
    const qc = new QueryClient({ defaultOptions: { queries: { retry: 2, retryDelay: 0 } } });
    const own = vi.fn().mockRejectedValue(refusal());
    let arrive!: (parts: { franchiseRefusal: string }) => void;
    const parts = new Promise<{ franchiseRefusal: string }>((resolve) => (arrive = resolve));
    seedShellContext(qc, "user-1", { org, lock, parts });
    const observer = new QueryObserver(qc, {
      queryKey: SHELL_PART_KEYS.franchise,
      queryFn: own,
      staleTime: 60_000,
    });
    const stop = observer.subscribe(() => {});
    arrive({ franchiseRefusal: refusal().message });
    await vi.waitFor(() => expect(observer.getCurrentResult().isError).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(own).not.toHaveBeenCalled();
    expect(observer.getCurrentResult().data).toBeUndefined();
    expect(isPlanUpgradeRequiredError(observer.getCurrentResult().error)).toBe(true);
    stop();
    qc.clear();
  });

  it.each([
    ["the plan refusal", refusal().message, 0],
    ["any other failure", "connection reset", 1],
  ])("a sidebar that mounts after %s", async (_name, message, calls) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = SHELL_PART_KEYS.franchise;
    await qc.prefetchQuery({ queryKey: key, queryFn: () => Promise.reject(new Error(message)) });
    const own = vi.fn().mockRejectedValue(new Error(message));
    const observer = new QueryObserver(qc, {
      queryKey: key,
      queryFn: own,
      retryOnMount: askAgainOnMount,
    });
    const stop = observer.subscribe(() => {});
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(own).toHaveBeenCalledTimes(calls);
    stop();
    qc.clear();
  });

  it("is the rule the sidebar's query uses", () => {
    const sidebar = readFileSync("src/components/AppSidebar.tsx", "utf8");
    expect(sidebar).toContain("retryOnMount: askAgainOnMount,");
  });
});
