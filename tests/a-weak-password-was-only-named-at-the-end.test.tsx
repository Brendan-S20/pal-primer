// @vitest-environment happy-dom
//
// #807, on the real forms. Brendan, 2026-11-09: "when you enter a password for
// an account when creating one; it doesn't tell you that the password is weak
// til you're all the way through, it should tell you as you try to move from
// then."
//
// Sign-up no longer takes a password: it is chosen on /reset-password, from
// the emailed link. So the form that sets one is driven here the way a person
// drives it:
//
//   - the rules are on screen before anything is typed;
//   - a password that breaks a rule leaves the button disabled and names the
//     rule beside the field;
//   - a password that meets every rule in lib/password-policy.ts lets it go;
//   - an auth-server refusal of a password the list passed (the leaked-
//     password check) stays beside the field, and nothing typed is lost.
//
// And Get started asks for no password anywhere.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  search: {} as Record<string, unknown>,
  navigate: vi.fn(),
  checkEmailAccount: vi.fn(),
  establishRecoverySession: vi.fn(),
  registerAccount: vi.fn(),
  sendEmailVerification: vi.fn(),
  bootstrapOrganization: vi.fn(),
  recordSmsConsent: vi.fn(),
  validateSignupCode: vi.fn(),
  lookupInviteByToken: vi.fn(),
  acceptPendingInvite: vi.fn(),
  signInWithPassword: vi.fn(),
  updateUser: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opts: Record<string, unknown>) => ({
    options: opts,
    useSearch: () => h.search,
  }),
  Link: ({ children, to, ...rest }: { children?: ReactNode; to?: string }) => {
    const { search: _s, ...attrs } = rest as Record<string, unknown>;
    return createElement("a", { href: to, ...attrs }, children);
  },
  useNavigate: () => h.navigate,
}));
vi.mock("@/lib/auth-entry.functions", () => ({
  checkEmailAccount: h.checkEmailAccount,
  registerAccount: h.registerAccount,
  sendEmailVerification: h.sendEmailVerification,
}));
vi.mock("@/lib/org.functions", () => ({
  bootstrapOrganization: h.bootstrapOrganization,
  recordSmsConsent: h.recordSmsConsent,
  validateSignupCode: h.validateSignupCode,
}));
vi.mock("@/lib/platform-onboarding.functions", () => ({
  lookupInviteByToken: h.lookupInviteByToken,
}));
vi.mock("@/lib/ensure-workspace", () => ({
  acceptPendingInvite: h.acceptPendingInvite,
  pendingInviteToken: () => null,
  rememberInviteToken: () => {},
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      signInWithPassword: h.signInWithPassword,
      updateUser: h.updateUser,
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      getSession: async () => ({ data: { session: { access_token: "t" } } }),
    },
  },
}));
vi.mock("@/lib/password-recovery", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/password-recovery")>();
  return {
    ...real,
    establishRecoverySession: h.establishRecoverySession,
    passwordResetRedirectHere: async () => "https://app.example/reset-password",
  };
});
vi.mock("sonner", () => ({
  toast: Object.assign(() => {}, { warning: () => {}, error: () => {}, success: () => {} }),
}));

import { Route as GetStarted } from "@/routes/get-started";
import { Route as ResetPassword } from "@/routes/reset-password";

// What Supabase Auth says when its leaked-password check refuses one.
const LEAKED = "Password is known to be weak and easy to guess, please choose a different one.";

let root: Root;
let host: HTMLElement;

function mount(Component: () => ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(Component)));
  });
}

async function settle() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

const $ = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);
const input = (id: string) => {
  const el = $<HTMLInputElement>(`#${id}`);
  if (!el) throw new Error(`no #${id} on screen:\n${host.textContent}`);
  return el;
};

function type(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function blur(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
}
function button(label: RegExp): HTMLButtonElement {
  const b = [...host.querySelectorAll("button")].find((x) => label.test(x.textContent ?? ""));
  if (!b) throw new Error(`no button ${label} on screen:\n${host.textContent}`);
  return b;
}
async function press(label: RegExp) {
  const b = button(label);
  await act(async () => {
    if (b.type === "submit" && b.form) b.form.requestSubmit(b);
    else b.click();
  });
  await settle();
}
const problemText = () => $("[data-password-problem]")?.textContent ?? "";
const serverText = () => $("[data-password-server-error]")?.textContent ?? "";

beforeEach(() => {
  for (const f of Object.values(h)) if (typeof f === "function" && "mockReset" in f) f.mockReset();
  h.search = {};
  sessionStorage.clear();
  h.checkEmailAccount.mockResolvedValue({ exists: false, pendingInvite: false });
  h.establishRecoverySession.mockResolvedValue({ ok: true });
  window.history.replaceState({}, "", "/reset-password");
  h.signInWithPassword.mockResolvedValue({ error: null });
  h.acceptPendingInvite.mockResolvedValue(false);
  h.bootstrapOrganization.mockResolvedValue({ promoStored: null });
  h.sendEmailVerification.mockResolvedValue({ ok: true });
  h.validateSignupCode.mockResolvedValue({ valid: true, message: "ok" });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const GetStartedPage = (GetStarted as unknown as { options: { component: () => ReactNode } })
  .options.component;
const ResetPasswordPage = (ResetPassword as unknown as { options: { component: () => ReactNode } })
  .options.component;

describe("Get started, new business: no password anywhere", () => {
  async function throughToFinish() {
    mount(GetStartedPage);
    await settle();
    expect($('input[type="password"]')).toBeNull();
    expect(host.textContent).toContain("We'll email you a link to set your password.");
    type(input("gs-email"), "owner@acme.test");
    await press(/^Continue$/);
    type(input("gs-org"), "Acme Pet Waste Removal");
    type(input("gs-name"), "Jane Doe");
    await press(/^Continue$/);
    expect($('input[type="password"]')).toBeNull();
  }

  it("the first step needs only an address, and asks the server nothing about it", async () => {
    mount(GetStartedPage);
    await settle();
    expect(button(/^Continue$/).disabled).toBe(true);
    type(input("gs-email"), "owner@acme");
    expect(button(/^Continue$/).disabled).toBe(true);
    type(input("gs-email"), "owner@acme.test");
    await press(/^Continue$/);
    expect(h.checkEmailAccount).not.toHaveBeenCalled();
    expect($("#gs-org")).not.toBeNull();
  });

  it("creating the account sends no password, and stops at the inbox", async () => {
    await throughToFinish();
    h.registerAccount.mockResolvedValueOnce({ ok: true, confirmEmail: true });
    await press(/Create my workspace/);
    const sent = h.registerAccount.mock.calls[0][0].data;
    expect(sent).toMatchObject({
      email: "owner@acme.test",
      orgName: "Acme Pet Waste Removal",
      displayName: "Jane Doe",
    });
    expect(sent).not.toHaveProperty("password");
    expect($("[data-check-email]")?.textContent).toMatch(/set your password/);
    expect(h.signInWithPassword).not.toHaveBeenCalled();
    expect(h.bootstrapOrganization).not.toHaveBeenCalled();
    expect(h.navigate).not.toHaveBeenCalled();
  });

  it("a failure stays on the form with everything typed still there", async () => {
    await throughToFinish();
    h.registerAccount.mockRejectedValueOnce(new Error("Could not create the account right now."));
    await press(/Create my workspace/);
    expect(host.textContent).toContain("Could not create the account right now.");
    await press(/^Back$/);
    expect(input("gs-org").value).toBe("Acme Pet Waste Removal");
    expect(input("gs-name").value).toBe("Jane Doe");
  });
});

describe("Get started, joining from an invitation link (staff invite accept)", () => {
  beforeEach(() => {
    h.search = { invite: "tok-1" };
    h.lookupInviteByToken.mockResolvedValue({
      ok: true,
      kind: "staff",
      email: "dispatch@acme.test",
      organization_name: "Acme",
      role: "dispatcher",
      role_label: "Dispatcher",
    });
  });

  it("asks for the emailed link, with no password and no token; nothing joins yet", async () => {
    mount(GetStartedPage);
    await settle();
    expect($('input[type="password"]')).toBeNull();
    type(input("gs-name"), "Dee Spatcher");
    h.registerAccount.mockResolvedValueOnce({ ok: true, confirmEmail: true });
    await press(/Create account and join/);
    expect(h.registerAccount).toHaveBeenCalledWith({
      data: { email: "dispatch@acme.test", displayName: "Dee Spatcher" },
    });
    expect($("[data-check-email]")?.textContent).toContain("dispatch@acme.test");
    expect(h.signInWithPassword).not.toHaveBeenCalled();
    expect(h.acceptPendingInvite).not.toHaveBeenCalled();
  });

  it("a failure stays on the form, with email and name intact", async () => {
    mount(GetStartedPage);
    await settle();
    type(input("gs-name"), "Dee Spatcher");
    h.registerAccount.mockRejectedValueOnce(new Error("Could not create the account right now."));
    await press(/Create account and join/);
    expect(host.textContent).toContain("Could not create the account right now.");
    expect(input("gs-email").value).toBe("dispatch@acme.test");
    expect(input("gs-name").value).toBe("Dee Spatcher");
    expect(h.navigate).not.toHaveBeenCalled();
  });
});

describe("the link in a sign-up confirmation email (?finish=signup)", () => {
  beforeEach(() => window.history.replaceState({}, "", "/reset-password?finish=signup"));

  it("offers to send a set-password link, and uses no session already on the device", async () => {
    // A session is there (the mock's getSession answers with one), as on a
    // device signed in to some other account.
    mount(ResetPasswordPage);
    await settle();
    expect(host.textContent).toContain("To finish creating your account");
    expect(button(/^Email me the link$/)).toBeTruthy();
    expect($('input[type="password"]')).toBeNull();
    expect(h.establishRecoverySession).not.toHaveBeenCalled();
    expect(h.updateUser).not.toHaveBeenCalled();
  });
});

describe("Reset password", () => {
  it("lists the rules, blocks a weak password with the rule named, and lets a strong one go", async () => {
    mount(ResetPasswordPage);
    await settle();
    expect($("[data-password-rules]")?.textContent).toContain("At least 8 characters");
    type(input("pw"), "short");
    type(input("pw2"), "short");
    expect(button(/Update password/).disabled).toBe(true);
    expect(problemText()).toMatch(/at least 8 characters/i);
    type(input("pw"), "correct horse");
    type(input("pw2"), "correct horse");
    expect(button(/Update password/).disabled).toBe(false);
  });

  it("an auth-server refusal stays on the form, beside the password, with both fields intact", async () => {
    // GoTrue's raw answer, as supabase-js hands it back from updateUser.
    h.updateUser.mockResolvedValueOnce({
      error: {
        name: "AuthWeakPasswordError",
        status: 422,
        code: "weak_password",
        message: LEAKED,
        reasons: ["pwned"],
      },
    });
    mount(ResetPasswordPage);
    await settle();
    type(input("pw"), "password1");
    type(input("pw2"), "password1");
    await press(/Update password/);
    expect(h.updateUser).toHaveBeenCalledWith({ password: "password1" });
    expect(serverText()).toContain("known to be weak");
    expect(input("pw").value).toBe("password1");
    expect(input("pw2").value).toBe("password1");
    expect(host.textContent).not.toContain("This link can't be used");
  });
});
