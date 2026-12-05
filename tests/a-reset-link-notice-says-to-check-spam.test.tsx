// @vitest-environment happy-dom
//
// #1174 item 6. After "Forgot password?" the confirmation sat under the form
// with no hint that a link that does not arrive is usually in spam. It is the
// page's own status box (inside the card, #1149), and now carries the hint.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
  requestPasswordReset: async (_s: unknown, email: string) => ({ ok: true, sentTo: email }),
}));

const { Route } = await import("@/routes/auth");
const { rememberSignInStep } = await import("@/lib/sign-in-handoff");
const AuthPage = (Route as unknown as { options: { component: () => ReactNode } }).options
  .component;

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  rememberSignInStep("owner@example.com");
  window.history.replaceState(null, "", "/auth");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(AuthPage)));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the reset-link confirmation on /auth", () => {
  it("keeps its wording and adds the spam hint, in the status box", async () => {
    const forgot = [...container.querySelectorAll("button")].find((b) =>
      /Forgot password/.test(b.textContent ?? ""),
    )!;
    await act(async () => forgot.click());
    const box = container.querySelector('[role="status"]');
    expect(box?.textContent).toContain(
      "Check owner@example.com for a reset link. It works once, for an hour.",
    );
    expect(box?.textContent).toContain("Not there? Check your spam or junk folder.");
    expect(box?.closest("form")).toBeNull();
  });

  it("scrolls the notice into view once, and not again when the person types", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const forgot = [...container.querySelectorAll("button")].find((b) =>
      /Forgot password/.test(b.textContent ?? ""),
    )!;
    await act(async () => forgot.click());
    expect(container.querySelector('[role="status"]')).not.toBeNull();
    expect(scroll).toHaveBeenCalledTimes(1);
    const field = container.querySelector<HTMLInputElement>("input")!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    for (const v of ["a", "ab", "abc"]) {
      await act(async () => {
        setValue.call(field, v);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    expect(field.value).toBe("abc");
    expect(scroll).toHaveBeenCalledTimes(1);
  });
});
