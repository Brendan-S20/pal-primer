// #1228: after #1173 an owner who joined through the "Set your password" link
// still read "Verify your email first" on setup step 6 "Get paid" and on the
// dashboard's Get started card. The line was fixed text on the step. These
// draw both places from what the real loadOnboardingStatus answers.

import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@tanstack/react-start", () => {
  const builder = {
    middleware: () => builder,
    inputValidator: () => builder,
    validator: () => builder,
    server: () => builder,
    client: () => builder,
    handler: (fn: unknown) => fn,
  };
  return {
    useServerFn: (f: unknown) => f,
    createServerFn: () => builder,
    createMiddleware: () => builder,
    createServerOnlyFn: (fn: unknown) => fn,
    createIsomorphicFn: () => ({ server: () => ({ client: (fn: unknown) => fn }) }),
    createClientOnlyFn: (fn: unknown) => fn,
  };
});
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (options: object) => ({
    options,
    useSearch: () => ({ step: "payouts" }),
  }),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
  useNavigate: () => () => undefined,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getUser: vi.fn(), updateUser: vi.fn() } },
  isImpersonationTab: () => false,
}));
vi.mock("@/hooks/useMyRole", async (orig) => ({
  ...(await orig<typeof import("@/hooks/useMyRole")>()),
  useMyRole: () => ({ role: "owner", isLoading: false }),
}));
vi.mock("@/lib/setup-guide", async (orig) => ({
  ...(await orig<typeof import("@/lib/setup-guide")>()),
  useSetupGuide: () => ({ phase: "open", userId: "owner-1" }),
}));

import { OnboardingChecklist } from "@/components/OnboardingChecklist";
import { loadOnboardingStatus } from "@/lib/onboarding.functions";
import { Route } from "@/routes/_authenticated/setup";
import { SETUP_VERIFY_EMAIL_FIRST } from "@/lib/verify-email-copy";

const WHEN = "2026-12-07T15:00:00Z";
const ASK = "Verify your email first.";

/** A new business, with the two places a confirmation can be recorded. */
async function load(orgVerifiedAt: string | null, authConfirmedAt: string | null) {
  const supabase = {
    auth: {
      getUser: async () => ({ data: { user: { email_confirmed_at: authConfirmedAt } } }),
    },
    from(table: string) {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "gt", "not"]) q[m] = () => q;
      const answer = () => {
        if (table === "user_roles") return { data: { organization_id: "org-a" } };
        if (table === "organizations") return { data: { email_verified_at: orgVerifiedAt } };
        return { count: 0, data: [] };
      };
      q.maybeSingle = async () => answer();
      q.single = async () => answer();
      q.then = (res: (v: unknown) => unknown) => Promise.resolve(answer()).then(res);
      return q;
    },
  };
  const run = loadOnboardingStatus as unknown as (c: unknown) => Promise<{
    emailVerified: boolean;
    steps: { id: string; description: string }[];
  }>;
  return run({ supabase, userId: "owner-1" });
}

function text(node: ReactNode, status: Awaited<ReturnType<typeof load>>) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(["onboarding-status"], status);
  qc.setQueryData(["my-org"], { organization: { id: "org-a", role: "owner" } });
  qc.setQueryData(["stripe-connect-status"], {
    emailVerified: status.emailVerified,
    connected: false,
    chargesEnabled: false,
  });
  return renderToStaticMarkup(<QueryClientProvider client={qc}>{node}</QueryClientProvider>)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
}

const SetupPage = (Route as unknown as { options: { component: () => ReactNode } }).options
  .component;
const PLACES = [
  ["setup step 6", () => <SetupPage />],
  ["the dashboard's Get started card", () => <OnboardingChecklist />],
] as const;

describe.each(PLACES)("#1228 %s", (_name, place) => {
  it.each([
    ["the set-password link", null, WHEN],
    ["the app's own verify link", WHEN, null],
  ])("offers only payouts to an owner verified by %s", async (_how, org, auth) => {
    const page = text(place(), await load(org, auth));
    expect(page).toContain("money lands in your bank. You can do this later.");
    expect(page).toContain("Set up payouts");
    expect(page).not.toMatch(/verify your email/i);
  });

  it("still tells an unverified owner to verify first", async () => {
    const page = text(place(), await load(null, null));
    expect(page).toContain(`money lands in your bank. ${ASK} You can do this later.`);
    expect(page).toContain("Set up payouts");
  });
});

describe("#1228 setup step 6 keeps the unverified panel", () => {
  it("shows the send-a-link block only to an unverified owner", async () => {
    expect(text(<SetupPage />, await load(null, null))).toContain(SETUP_VERIFY_EMAIL_FIRST);
    expect(text(<SetupPage />, await load(null, WHEN))).not.toContain(SETUP_VERIFY_EMAIL_FIRST);
  });
});
