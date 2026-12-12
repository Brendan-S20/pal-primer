// @vitest-environment happy-dom
//
// /invite/:token at 390 px. The invited address and the business name were
// printed in plain elements, so one unbroken word (a long email, a business
// name with no spaces) pushed the card wider than the phone. The signed-out
// staff line and the address row already allowed a break; the signed-in lines,
// the platform sign-in line and the business name did not.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TOKEN = "s".repeat(48);
const LONG_EMAIL = `${"a".repeat(60)}@${"b".repeat(40)}.test`;
const LONG_ORG = "W".repeat(70);
const h = vi.hoisted(() => ({
  kind: "staff" as string,
  sessionEmail: null as string | null,
}));
const invite = () => ({
  ok: true,
  kind: h.kind,
  email: LONG_EMAIL,
  role: "tech",
  role_label: "Technician",
  organization_name: LONG_ORG,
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
  useNavigate: () => async () => {},
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (o: { enabled?: boolean; queryKey?: string[] }) =>
    o.enabled === false
      ? { data: undefined, isLoading: false }
      : o.queryKey?.[0] === "invite-readiness"
        ? { data: { ready: true }, isLoading: false }
        : { data: invite(), isLoading: false },
  useMutation: () => ({ mutate: () => {}, isPending: false }),
  useQueryClient: () => ({ removeQueries: () => {} }),
}));
vi.mock("@/lib/platform-onboarding.functions", () => ({
  lookupInviteByToken: async () => invite(),
  acceptPlatformInvite: async () => ({}),
  checkInviteReadiness: async () => ({ ready: true }),
  inviteNeedsNewAccount: async () => ({ newAccount: false }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: async () => ({
        data: { user: h.sessionEmail ? { email: h.sessionEmail } : null },
      }),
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
const render = async () => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(InvitePage)));
  for (let i = 0; i < 5; i++)
    await act(async () => {
      await Promise.resolve();
    });
};

// An element can wrap a single long word only if it carries one of these.
const canBreak = (el: Element | null) =>
  !!el && /\bbreak-(all|words)\b|\boverflow-wrap-anywhere\b/.test(el.className);
const elementWith = (text: string, tag: string) =>
  [...container.querySelectorAll(tag)].find((e) => e.textContent === text) ?? null;

beforeEach(() => {
  h.kind = "staff";
  h.sessionEmail = null;
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the invite page with an unbroken email and business name", () => {
  it("lets the business name wrap", async () => {
    await render();
    expect(canBreak(elementWith(LONG_ORG, "div"))).toBe(true);
  });

  it("lets the address wrap when signed in as somebody else", async () => {
    h.sessionEmail = `${"c".repeat(70)}@other.test`;
    await render();
    const strongs = [...container.querySelectorAll("strong")];
    expect(strongs.length).toBe(2);
    for (const s of strongs) expect(canBreak(s)).toBe(true);
  });

  it("lets the address wrap when signed in as the invited address", async () => {
    h.sessionEmail = LONG_EMAIL;
    await render();
    const strong = elementWith(LONG_EMAIL, "strong");
    expect(strong).not.toBeNull();
    expect(canBreak(strong)).toBe(true);
  });

  it("lets the address wrap on a platform invite's sign-in line", async () => {
    h.kind = "platform";
    await render();
    const strong = elementWith(LONG_EMAIL, "strong");
    expect(strong).not.toBeNull();
    expect(canBreak(strong)).toBe(true);
  });
});
