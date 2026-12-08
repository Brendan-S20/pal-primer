// @vitest-environment happy-dom
//
// #1109 item 1. The invite page's Continue: an invitee whose address has no
// account goes straight to /get-started?invite=<token>; one who has an account
// (or whose answer could not be had) goes to /auth?invite=<token> as before.
// The join form's email is the invited address and cannot be edited.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TOKEN = "t".repeat(48);
const h = vi.hoisted(() => ({
  navigate: vi.fn(async () => {}),
  needsNewAccount: vi.fn(),
}));
const INVITE = {
  ok: true,
  kind: "staff",
  email: "new@invited.test",
  role: "tech",
  role_label: "Technician",
  organization_name: "Waggin Tails Co",
  invitee_name: null,
};

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opts: Record<string, unknown>) => ({
    options: opts,
    useParams: () => ({ token: TOKEN }),
    useSearch: () => ({ invite: TOKEN }),
  }),
  Link: ({ children, to }: { children?: ReactNode; to?: string }) =>
    createElement("a", { href: to }, children),
  useNavigate: () => h.navigate,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (o: { enabled?: boolean }) =>
    o.enabled === false
      ? { data: undefined, isLoading: false }
      : { data: INVITE, isLoading: false },
  useMutation: () => ({ mutate: () => {}, isPending: false }),
  useQueryClient: () => ({ removeQueries: () => {} }),
}));
vi.mock("@/lib/platform-onboarding.functions", () => ({
  lookupInviteByToken: async () => INVITE,
  acceptPlatformInvite: async () => ({}),
  checkInviteReadiness: async () => ({ ready: true }),
  inviteNeedsNewAccount: (a: unknown) => h.needsNewAccount(a),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: async () => ({ data: { user: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  },
}));
vi.mock("@/lib/ensure-workspace", () => ({
  acceptPendingInvite: async () => null,
  rememberInviteToken: () => {},
}));
vi.mock("@/hooks/useOfflineSignOut", () => ({
  useOfflineSignOut: () => ({ signOut: async () => true, dialog: null }),
}));
vi.mock("@/components/Logo", () => ({ Logo: () => null }));

const { Route } = await import("@/routes/invite.$token");
const InvitePage = (Route as unknown as { options: { component: () => ReactNode } }).options
  .component;

let container: HTMLDivElement;
let root: Root;
const flush = async () => {
  for (let i = 0; i < 5; i++)
    await act(async () => {
      await Promise.resolve();
    });
};

beforeEach(async () => {
  h.navigate.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(InvitePage)));
  await flush();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const pressContinue = async () => {
  const btn = [...container.querySelectorAll("button")].find((b) => b.textContent === "Create account")!;
  await act(async () => btn.click());
  await flush();
};

// Since #1230 item 5 the one Continue is two buttons; "Create account" keeps
// the #1109 check below.
describe("the invite page's Create account", () => {
  it("goes straight to the join form when the address has no account", async () => {
    h.needsNewAccount.mockResolvedValue({ newAccount: true });
    await pressContinue();
    expect(h.needsNewAccount).toHaveBeenCalledWith({ data: { token: TOKEN } });
    expect(h.navigate).toHaveBeenCalledTimes(1);
    expect(h.navigate).toHaveBeenCalledWith({ to: "/get-started", search: { invite: TOKEN } });
  });

  it("keeps today's path to sign in when the address has an account", async () => {
    h.needsNewAccount.mockResolvedValue({ newAccount: false });
    await pressContinue();
    expect(h.navigate).toHaveBeenCalledWith({ to: "/auth", search: { invite: TOKEN } });
  });

  it("keeps today's path to sign in when the answer cannot be had", async () => {
    h.needsNewAccount.mockRejectedValue(new Error("offline"));
    await pressContinue();
    expect(h.navigate).toHaveBeenCalledWith({ to: "/auth", search: { invite: TOKEN } });
  });
});
