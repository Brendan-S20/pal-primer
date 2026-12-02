// @vitest-environment happy-dom
//
// #1136. A new owner sets a password from the sign-up email, and
// /reset-password hands the tab to /auth to land the session. /auth's mount
// effect builds the business and works out where to go, a few round trips,
// and all that time it drew "Sign in or create your account" with an empty
// email box. On a slow connection the owner sat there and started typing,
// then was moved to /onboarding without being asked for anything.
//
// While a password just saved is being landed, /auth says it is signing the
// person in. An ordinary visit, and a hand-off whose session turns out to be
// gone, still get the form.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Identity =
  | { ok: true; userId: string; verified: boolean; user: { id: string } }
  | { ok: false; rejected: boolean };

const h = vi.hoisted(() => ({
  navigate: vi.fn(),
  identity: null as null | { resolve: (i: Identity) => void },
  bootstrap: null as null | { resolve: (v: boolean) => void },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({ options }),
  useNavigate: () => h.navigate,
  useRouter: () => ({
    history: { replace: () => {}, push: () => {} },
    latestLocation: { pathname: "/auth" },
  }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ removeQueries: () => {} }),
}));
vi.mock("@tanstack/react-start", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth: {} } }));
vi.mock("@/lib/auth-entry.functions", () => ({ checkEmailAccount: async () => ({}) }));
vi.mock("@/lib/platform-onboarding.functions", () => ({ lookupInviteByToken: async () => ({}) }));
vi.mock("@/lib/offline/identity", () => ({
  resolveIdentity: () =>
    new Promise<Identity>((resolve) => {
      h.identity = { resolve };
    }),
  probeIdentity: async () => "unknown",
  trustFreshSignIn: () => {},
}));
vi.mock("@/lib/offline/api-recovery", () => ({ startApiRecovery: () => () => {} }));
vi.mock("@/lib/ensure-workspace", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ensureBootstrapped: () =>
    new Promise<boolean>((resolve) => {
      h.bootstrap = { resolve };
    }),
}));
vi.mock("@/components/PublicShell", () => ({
  PublicShell: ({ children }: { children?: ReactNode }) => createElement("main", null, children),
}));
vi.mock("@/hooks/useOfflineSignOut", () => ({
  useOfflineSignOut: () => ({ signOut: async () => true, dialog: null }),
}));

const { Route } = await import("@/routes/auth");
const recovery: Partial<typeof import("@/lib/password-recovery")> =
  await import("@/lib/password-recovery");
// What /reset-password does on a saved password, just before it goes to /auth.
// Optional so that, run against the code before #1136, these fail on what the
// owner saw (the sign-in form) rather than on a missing name.
const passwordJustSaved = () => recovery.handOffPasswordSet?.();
const AuthPage = (Route as unknown as { options: { component: () => ReactNode } }).options
  .component;

const OWNER = { id: "22222222-2222-2222-2222-222222222222" };
let container: HTMLDivElement;
let root: Root;

async function mount() {
  window.history.replaceState(null, "", "/auth");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(createElement(AuthPage));
  });
}
const signInForm = () =>
  container.textContent?.includes("Sign in or create your account") ||
  !!container.querySelector("#si-email");

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  h.navigate.mockReset();
  h.identity = null;
  h.bootstrap = null;
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("a password just set from the sign-up email", () => {
  it("says it is signing in, not 'Sign in or create your account', until it lands on /onboarding", async () => {
    passwordJustSaved();
    await mount();
    // Asking who is signed in.
    expect(signInForm()).toBe(false);
    expect(container.textContent).toContain("Signing you in…");

    // Building the business.
    await act(async () =>
      h.identity!.resolve({ ok: true, userId: OWNER.id, verified: true, user: OWNER }),
    );
    expect(h.bootstrap).not.toBeNull();
    expect(signInForm()).toBe(false);
    expect(container.textContent).toContain("Signing you in…");

    await act(async () => h.bootstrap!.resolve(true));
    expect(h.navigate).toHaveBeenCalledWith({ to: "/onboarding" });
    expect(signInForm()).toBe(false);
  });

  it("is taken once: the next visit to /auth is an ordinary one", async () => {
    passwordJustSaved();
    await mount();
    expect(recovery.isPasswordJustSet?.()).not.toBe(true);
    act(() => root.unmount());
    container.remove();

    await mount();
    expect(signInForm()).toBe(true);
  });

  it("shows the form if the session turns out to be gone", async () => {
    passwordJustSaved();
    await mount();
    expect(signInForm()).toBe(false);
    await act(async () => h.identity!.resolve({ ok: false, rejected: true }));
    expect(signInForm()).toBe(true);
    expect(h.navigate).not.toHaveBeenCalled();
  });
});

describe("an ordinary visit to /auth", () => {
  it("shows the sign-in form while it checks for a session, as before", async () => {
    await mount();
    expect(signInForm()).toBe(true);
  });
});
