// @vitest-environment happy-dom
//
// #1109 item 2. "Forgot password?" only appeared on the password step, so
// someone who knew they had forgotten looked for it on the first screen. It is
// now on the email step too: the same request and the same notice as the
// password step's link, for the address typed, and not on an invitation.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const resetCalls: string[] = [];

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({ options }),
  useNavigate: () => vi.fn(),
  useRouter: () => ({ history: { replace: () => {} } }),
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
vi.mock("@/lib/platform-onboarding.functions", () => ({
  lookupInviteByToken: async () => ({ ok: false }),
}));
vi.mock("@/lib/offline/identity", () => ({
  resolveIdentity: () => new Promise(() => {}),
  probeIdentity: async () => "unknown",
  trustFreshSignIn: () => {},
}));
vi.mock("@/components/PublicShell", () => ({
  PublicShell: ({ children }: { children?: ReactNode }) => createElement("main", null, children),
}));
vi.mock("@/hooks/useOfflineSignOut", () => ({
  useOfflineSignOut: () => ({ signOut: async () => true, dialog: null }),
}));
vi.mock("@/lib/password-recovery", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  passwordResetRedirectHere: async () => "https://app.test/reset-password",
  requestPasswordReset: async (_s: unknown, email: string) => {
    resetCalls.push(email);
    return { ok: true, sentTo: email };
  },
}));

const { Route } = await import("@/routes/auth");
const AuthPage = (Route as unknown as { options: { component: () => ReactNode } }).options
  .component;

let container: HTMLDivElement;
let root: Root;

async function mount(url: string) {
  localStorage.clear();
  sessionStorage.clear();
  resetCalls.length = 0;
  window.history.replaceState(null, "", url);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(AuthPage)));
}
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const forgotButton = () =>
  [...container.querySelectorAll("button")].find((b) =>
    /Forgot password/.test(b.textContent ?? ""),
  );
const emailField = () => container.querySelector<HTMLInputElement>("#si-email")!;
async function type(v: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(emailField(), v);
    emailField().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Forgot password? on the /auth email step", () => {
  beforeEach(async () => mount("/auth"));

  it("is there on the first screen, and sends the reset for the typed address", async () => {
    expect(container.querySelector("#si-pw")).toBeNull();
    await type("owner@example.com");
    await act(async () => forgotButton()!.click());
    expect(resetCalls).toEqual(["owner@example.com"]);
    const box = container.querySelector('[role="status"]');
    expect(box?.textContent).toContain(
      "Check owner@example.com for a reset link. It works once, for an hour.",
    );
    expect(box?.textContent).toContain("Not there? Check your spam or junk folder.");
  });

  it("sends nothing for an empty or invalid address, and says what to do", async () => {
    await act(async () => forgotButton()!.click());
    expect(resetCalls).toEqual([]);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Enter your email address first.",
    );
    await type("not-an-email");
    await act(async () => forgotButton()!.click());
    expect(resetCalls).toEqual([]);
  });

  it("scrolls the notice into view once, and not again when the person types", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    await type("owner@example.com");
    await act(async () => forgotButton()!.click());
    expect(container.querySelector('[role="status"]')).not.toBeNull();
    expect(scroll).toHaveBeenCalledTimes(1);
    for (const v of ["a", "ab", "abc"]) await type(v);
    expect(scroll).toHaveBeenCalledTimes(1);
  });
});

describe("on an invitation", () => {
  it("the email step has no Forgot password? link", async () => {
    await mount("/auth?invite=tok123");
    expect(container.querySelector("#si-email")).not.toBeNull();
    expect(forgotButton()).toBeUndefined();
  });
});
