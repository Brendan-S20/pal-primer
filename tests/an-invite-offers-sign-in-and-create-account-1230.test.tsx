// @vitest-environment happy-dom
//
// #1230 item 5. The invite page said "Sign in or create an account … to
// accept" over one Continue button that took a new address to the join form,
// so someone who already had an account had to find the small "Sign in" link
// on the next screen. It now has a button for each, and both carry the
// invitation: Sign in goes to /auth?invite=<token>, where signing in accepts
// the remembered invite (ensure-workspace's acceptPendingInvite), and Create
// account goes to /get-started?invite=<token> (or sign-in when the address
// already has an account, #1109).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TOKEN = "s".repeat(48);
const h = vi.hoisted(() => ({
  navigate: vi.fn(async () => {}),
  needsNewAccount: vi.fn(),
  kind: "staff" as string,
}));
const invite = () => ({
  ok: true,
  kind: h.kind,
  email: "has.account@invited.test",
  role: "tech",
  role_label: "Technician",
  organization_name: "Waggin Tails Co",
  invitee_name: null,
});

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opts: Record<string, unknown>) => ({
    options: opts,
    useParams: () => ({ token: TOKEN }),
    useSearch: () => ({}),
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
      : { data: invite(), isLoading: false },
  useMutation: () => ({ mutate: () => {}, isPending: false }),
  useQueryClient: () => ({ removeQueries: () => {} }),
}));
vi.mock("@/lib/platform-onboarding.functions", () => ({
  lookupInviteByToken: async () => invite(),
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
const render = async () => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(InvitePage)));
  await flush();
};
const buttons = () => [...container.querySelectorAll("button")].map((b) => b.textContent);
const press = async (label: string) => {
  const btn = [...container.querySelectorAll("button")].find((b) => b.textContent === label)!;
  await act(async () => btn.click());
  await flush();
};

beforeEach(() => {
  h.navigate.mockClear();
  h.needsNewAccount.mockReset();
  h.kind = "staff";
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("a signed-out teammate invite", () => {
  it("offers Sign in and Create account, and no bare Continue", async () => {
    await render();
    expect(buttons()).toEqual(["Sign in", "Create account"]);
    expect(container.textContent).toContain("Sign in or create an account as");
  });

  it("Sign in goes to sign-in with the invitation, without asking about the account", async () => {
    await render();
    await press("Sign in");
    expect(h.needsNewAccount).not.toHaveBeenCalled();
    expect(h.navigate).toHaveBeenCalledTimes(1);
    expect(h.navigate).toHaveBeenCalledWith({ to: "/auth", search: { invite: TOKEN } });
  });

  it("Create account goes to the join form with the invitation", async () => {
    h.needsNewAccount.mockResolvedValue({ newAccount: true });
    await render();
    await press("Create account");
    expect(h.navigate).toHaveBeenCalledWith({ to: "/get-started", search: { invite: TOKEN } });
  });
});

describe("a signed-out platform invite", () => {
  it("keeps its one Sign in, which returns to this page", async () => {
    h.kind = "platform";
    await render();
    expect(buttons()).toEqual(["Sign in"]);
    await press("Sign in");
    expect(h.navigate).toHaveBeenCalledWith({
      to: "/auth",
      search: { redirect: `/invite/${TOKEN}` },
    });
  });
});

describe("signing in from /auth?invite= accepts the invite", () => {
  it("is what ensure-workspace does with the remembered token", () => {
    const src = readFileSync(
      join(import.meta.dirname, "..", "src/lib/ensure-workspace.ts"),
      "utf8",
    );
    expect(src).toContain("if (await acceptPendingInvite()) return false;");
  });
});
