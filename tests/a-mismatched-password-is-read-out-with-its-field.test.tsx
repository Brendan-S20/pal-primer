// @vitest-environment happy-dom
//
// /reset-password: "Passwords don't match." was drawn under Confirm password
// and the field was marked aria-invalid, but nothing tied the two together, so
// a screen reader on the field heard "invalid entry" with no reason. The
// message is now the field's description, and it is gone when the two match.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
  useNavigate: () => vi.fn(),
  Link: ({ to, children }: { to: string; children?: ReactNode }) =>
    createElement("a", { href: to }, children),
}));
vi.mock("@/components/PublicShell", () => ({
  PublicShell: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) },
  },
}));
vi.mock("@/lib/password-recovery", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  establishRecoverySession: async () => ({ ok: true }),
}));

describe("Confirm password on /reset-password", () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(async () => {
    window.history.replaceState(null, "", "/reset-password");
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const { Route } = await import("@/routes/reset-password");
    const Page = (Route as unknown as { options: { component: ComponentType } }).options.component;
    await act(async () => root.render(createElement(Page)));
    await act(async () => {});
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const type = async (id: string, value: string) => {
    const field = host.querySelector<HTMLInputElement>(`#${id}`)!;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      set.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  it("names the mismatch as the field's description, and drops it when they match", async () => {
    await type("pw", "Fake-QA-Passw0rd!x9");
    await type("pw2", "Fake-QA-Passw0rd");
    const field = host.querySelector<HTMLInputElement>("#pw2")!;
    expect(field.getAttribute("aria-invalid")).toBe("true");
    const id = field.getAttribute("aria-describedby");
    expect(id).toBeTruthy();
    expect(host.querySelector(`#${id}`)?.textContent).toBe("Passwords don't match.");

    await type("pw2", "Fake-QA-Passw0rd!x9");
    expect(field.getAttribute("aria-invalid")).toBeNull();
    expect(field.getAttribute("aria-describedby")).toBeNull();
  });
});
