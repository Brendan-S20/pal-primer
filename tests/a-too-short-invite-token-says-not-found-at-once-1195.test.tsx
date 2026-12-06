// @vitest-environment happy-dom
//
// #1195. /invite/abc stayed on "Checking invite…" for about ten seconds: the
// lookup refuses a token under 10 characters before it reads anything, and the
// page's query retried that refusal three times with backoff. A token the
// server would refuse unread can never be an invitation, so the page says
// "Invite not found" at once and asks nothing. A token of normal length is
// looked up exactly as before.

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { inviteTokenCanExist } from "@/lib/invite-copy";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  token: "abc",
  lookup: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opts: Record<string, unknown>) => ({
    options: opts,
    useParams: () => ({ token: h.token }),
  }),
  Link: ({ children, to }: { children?: ReactNode; to?: string }) =>
    createElement("a", { href: to }, children),
  useNavigate: () => vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/platform-onboarding.functions", () => ({
  lookupInviteByToken: (a: unknown) => h.lookup(a),
  acceptPlatformInvite: async () => ({}),
  checkInviteReadiness: async () => ({ ready: true }),
  inviteNeedsNewAccount: async () => ({ newAccount: false }),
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

let root: Root | undefined;
let container: HTMLDivElement | undefined;

async function open(token: string) {
  h.token = token;
  h.lookup.mockReset();
  // The server's own validator: under 10 characters it throws, it does not answer.
  h.lookup.mockImplementation(async ({ data }: { data: { token: string } }) => {
    if (data.token.length < 10) throw new Error("Invalid input");
    return { ok: false, kind: undefined, reason: "not_found" };
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient(); // default retry, as the app's
  await act(async () =>
    root!.render(createElement(QueryClientProvider, { client }, createElement(InvitePage))),
  );
  // Settle promises only: no timers advance, so a retry backoff would still be waiting.
  for (let i = 0; i < 8; i++)
    await act(async () => {
      await Promise.resolve();
    });
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

describe("an invite link too short to be an invitation", () => {
  it("says the invite was not found without waiting on retries", async () => {
    await open("abc");
    expect(container!.textContent).not.toContain("Checking invite");
    expect(container!.textContent).toContain("Invite not found.");
    expect(h.lookup).not.toHaveBeenCalled();
  });
});

describe("a link of normal length", () => {
  it("is still looked up", async () => {
    await open("t".repeat(48));
    expect(h.lookup).toHaveBeenCalledTimes(1);
    expect(container!.textContent).toContain("Invite not found.");
  });

  it("uses the server's own bounds", () => {
    expect(inviteTokenCanExist("a".repeat(9))).toBe(false);
    expect(inviteTokenCanExist("a".repeat(10))).toBe(true);
    expect(inviteTokenCanExist("a".repeat(200))).toBe(true);
    expect(inviteTokenCanExist("a".repeat(201))).toBe(false);
  });
});
