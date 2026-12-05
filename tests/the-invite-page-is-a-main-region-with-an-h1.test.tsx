// @vitest-environment happy-dom
// The signed-out invite page (app.houndstack.com/invite/<token>), checked at
// 360/390/1280. It was a plain <div> with no <main> landmark and no heading:
// the title ("Join HoundStack"/"Join the team") was a styled div, so a screen
// reader jumping to the main region or the heading list found nothing.

/* eslint-disable @typescript-eslint/no-explicit-any -- fakes */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ lookup: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opts: Record<string, unknown>) => ({
    options: opts,
    useParams: () => ({ token: "abc" }),
  }),
  Link: ({ children, to }: { children?: ReactNode; to?: string }) =>
    createElement("a", { href: to }, children),
  useNavigate: () => () => {},
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/platform-onboarding.functions", () => ({
  lookupInviteByToken: h.lookup,
  acceptPlatformInvite: vi.fn(),
  checkInviteReadiness: vi.fn(),
  inviteNeedsNewAccount: vi.fn(),
}));
vi.mock("@/lib/ensure-workspace", () => ({
  acceptPendingInvite: vi.fn(),
  rememberInviteToken: () => {},
}));
vi.mock("@/hooks/useOfflineSignOut", () => ({
  useOfflineSignOut: () => ({ signOut: async () => true, dialog: null }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: async () => ({ data: { user: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  },
}));
vi.mock("sonner", () => ({ toast: { success: () => {}, error: () => {} } }));

import { Route } from "@/routes/invite.$token";

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
  host = null;
});

async function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const Page = (Route as any).options.component;
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client: qc }, createElement(Page)));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  return host;
}

describe("the signed-out invite page", () => {
  it.each([
    [
      "a good invite",
      { ok: true, kind: "staff", email: "a@b.co", role: "tech", organization_name: "Acme" },
    ],
    ["a bad invite", { ok: false }],
  ])("is one main region with one h1 for %s", async (_n, data) => {
    h.lookup.mockResolvedValue(data);
    const el = await mount();
    expect(el.querySelectorAll("main")).toHaveLength(1);
    const h1s = el.querySelectorAll("main h1");
    expect(h1s).toHaveLength(1);
    expect(h1s[0].textContent?.trim().length).toBeGreaterThan(0);
  });
});
