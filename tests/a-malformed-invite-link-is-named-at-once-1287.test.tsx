// @vitest-environment happy-dom
//
// #1287: /invite/<short token> held "Checking invite…" for about 3 s on live,
// waiting on the session check, before saying "Invite not found." A token the
// lookup can never accept is named at once, without waiting on the session.
import { describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({
    options,
    useParams: () => ({ token: "short" }),
  }),
  Link: ({ children }: { children?: ReactNode }) => createElement("a", null, children),
  useNavigate: () => vi.fn(),
}));
vi.mock("@tanstack/react-start", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useServerFn: (fn: unknown) => fn,
}));
const lookup = vi.fn(async () => ({ ok: false, reason: "not_found" }));
vi.mock("@/lib/platform-onboarding.functions", () => ({
  lookupInviteByToken: () => lookup(),
  acceptPlatformInvite: async () => ({}),
  checkInviteReadiness: async () => ({ ready: true }),
  inviteNeedsNewAccount: async () => ({}),
}));
// The session check never answers: the page must not wait on it.
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: () => new Promise(() => {}),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  },
}));
vi.mock("@/lib/ensure-workspace", () => ({
  acceptPendingInvite: async () => true,
  rememberInviteToken: () => {},
}));
vi.mock("@/hooks/useOfflineSignOut", () => ({
  useOfflineSignOut: () => ({ signOut: async () => true, dialog: null }),
}));

const { Route } = await import("@/routes/invite.$token");
const Page = (Route as unknown as { options: { component: () => ReactNode } }).options.component;

describe("an invite link too short to be real", () => {
  it("says Invite not found at once, without waiting on the session or asking the server", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client }, createElement(Page)));
    });
    const text = container.textContent ?? "";
    expect(text).not.toContain("Checking invite");
    expect(text).toContain("Invite not found.");
    expect(lookup).not.toHaveBeenCalled();
    act(() => root.unmount());
    container.remove();
  });
});
