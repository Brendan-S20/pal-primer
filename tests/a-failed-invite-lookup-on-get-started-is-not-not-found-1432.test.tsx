// @vitest-environment happy-dom
//
// Get started › Join your team (/get-started?invite=<token>). When the invite
// lookup itself fails (offline, server down, or since #1433 a failed read on
// the server), the page said "We couldn't find it.", so a new teammate was told
// a good invite doesn't exist (#1432). It now shows the sentence /invite/:token
// already uses: "Couldn't check this invite". A real not-found, an expired
// invite and a token too short to exist keep their current text. The real page
// is mounted; the lookup is a fake.

/* eslint-disable @typescript-eslint/no-explicit-any -- fakes */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  search: {} as Record<string, unknown>,
  lookupInviteByToken: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opts: Record<string, unknown>) => ({
    options: opts,
    useSearch: () => h.search,
  }),
  Link: ({ children, to }: { children?: ReactNode; to?: string }) =>
    createElement("a", { href: to }, children),
  useNavigate: () => () => {},
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/auth-entry.functions", () => ({
  checkEmailAccount: vi.fn(),
  checkNewPassword: async () => ({ ok: true, problem: null }),
  registerAccount: vi.fn(),
  sendEmailVerification: vi.fn(),
}));
vi.mock("@/lib/org.functions", () => ({
  bootstrapOrganization: vi.fn(),
  recordSmsConsent: vi.fn(),
  validateSignupCode: vi.fn(),
}));
vi.mock("@/lib/platform-onboarding.functions", () => ({
  lookupInviteByToken: h.lookupInviteByToken,
}));
vi.mock("@/lib/ensure-workspace", () => ({
  acceptPendingInvite: vi.fn(),
  pendingInviteToken: () => null,
  rememberInviteToken: () => {},
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      getSession: async () => ({ data: { session: null } }),
    },
  },
}));
vi.mock("sonner", () => ({
  toast: Object.assign(() => {}, { warning: () => {}, error: () => {}, success: () => {} }),
}));

import { Route as GetStarted } from "@/routes/get-started";

const Page = (GetStarted as unknown as { options: { component: () => ReactNode } }).options
  .component;
let root: Root;
let host: HTMLElement;

async function mount(token: string) {
  h.search = { invite: token };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient();
  act(() => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(Page)));
  });
  for (let i = 0; i < 100 && /Checking your invitation/.test(host.textContent ?? ""); i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  expect(host.textContent).not.toContain("Checking your invitation");
}
const heading = () => host.querySelector("h1")?.textContent;
const GOOD = "t".repeat(48);

beforeEach(() => {
  h.lookupInviteByToken.mockReset();
  sessionStorage.clear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("Get started › Join your team, when the invite lookup fails (#1432)", () => {
  it("a failed read on the server (#1433 throws) says it couldn't check, not that it's missing", async () => {
    h.lookupInviteByToken.mockRejectedValue(new Error("Couldn't check this invite"));
    await mount(GOOD);
    expect(heading()).toBe("Couldn't check this invite");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "We couldn't reach HoundStack. Check your connection and reload this page to try again.",
    );
    expect(host.textContent).not.toContain("We couldn't find it.");
    expect(host.textContent).not.toContain("This invitation can't be used");
  });

  it("a request that never reaches the server says the same", async () => {
    h.lookupInviteByToken.mockRejectedValue(new TypeError("Failed to fetch"));
    await mount(GOOD);
    expect(heading()).toBe("Couldn't check this invite");
    expect(host.textContent).not.toContain("We couldn't find it.");
  });
});

describe("Get started › Join your team, answers that stay as they were", () => {
  it("an invite the server says doesn't exist still reads \"We couldn't find it.\"", async () => {
    h.lookupInviteByToken.mockResolvedValue({ ok: false, reason: "not_found" } as any);
    await mount(GOOD);
    expect(heading()).toBe("This invitation can't be used");
    expect(host.textContent).toContain("We couldn't find it.");
    expect(host.textContent).not.toContain("Couldn't check this invite");
  });

  it("an expired invite still says it has expired", async () => {
    h.lookupInviteByToken.mockResolvedValue({ ok: false, kind: "staff", reason: "expired" } as any);
    await mount(GOOD);
    expect(heading()).toBe("This invitation can't be used");
    expect(host.textContent).toContain("It has expired.");
    expect(host.textContent).not.toContain("Couldn't check this invite");
  });

  it('a token too short to exist, which the validator refuses, still reads "We couldn\'t find it."', async () => {
    h.lookupInviteByToken.mockRejectedValue(new Error("Invalid input"));
    await mount("abc");
    expect(heading()).toBe("This invitation can't be used");
    expect(host.textContent).toContain("We couldn't find it.");
    expect(host.textContent).not.toContain("Couldn't check this invite");
  });
});
