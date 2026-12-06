// @vitest-environment happy-dom
//
// When the lookup request behind /invite/<token> fails (offline, server down),
// the card said "Can't use this invite. Invite not found." about a link that
// may be perfectly good. It must say the check could not be made.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let token = "abcdefghijklmnop1234";
let lookup: () => Promise<unknown> = async () => {
  throw new TypeError("Failed to fetch");
};

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({
    options,
    useParams: () => ({ token }),
  }),
  Link: ({ children }: { children?: ReactNode }) => createElement("a", null, children),
  useNavigate: () => vi.fn(),
}));
vi.mock("@tanstack/react-start", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@/lib/platform-onboarding.functions", () => ({
  lookupInviteByToken: () => lookup(),
  acceptPlatformInvite: async () => ({}),
  checkInviteReadiness: async () => ({ ready: true }),
  inviteNeedsNewAccount: async () => ({}),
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
  acceptPendingInvite: async () => true,
  rememberInviteToken: () => {},
}));
vi.mock("@/hooks/useOfflineSignOut", () => ({
  useOfflineSignOut: () => ({ signOut: async () => true, dialog: null }),
}));

const { Route } = await import("@/routes/invite.$token");
const Page = (Route as unknown as { options: { component: () => ReactNode } }).options.component;

let root: Root;
let container: HTMLDivElement;

async function show() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client }, createElement(Page)));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  return container.textContent ?? "";
}

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the invite page when the lookup request fails", () => {
  it("says it could not check, not that the invite was not found", async () => {
    const text = await show();
    expect(text).toContain("couldn't reach HoundStack");
    expect(text).not.toContain("Invite not found");
    expect(text).not.toContain("Failed to fetch");
  });

  it("still says not found when the server answers that it is not found", async () => {
    lookup = async () => ({ ok: false, reason: "not_found" });
    const text = await show();
    expect(text).toContain("Invite not found.");
    expect(text).not.toContain("couldn't reach HoundStack");
  });

  it("keeps today's text for a token too short to be real (the server rejects it)", async () => {
    token = "abc";
    lookup = async () => {
      throw new Error("Invalid input");
    };
    const text = await show();
    expect(text).toContain("Invite not found.");
  });
});
