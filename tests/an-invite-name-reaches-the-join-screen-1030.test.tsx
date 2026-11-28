// @vitest-environment happy-dom
//
// The invite form takes an optional name, the join screen starts with it, and a
// just-sent invite offers Copy link once (#1030). Both real pages are driven;
// every server function is a fake, so no invite is sent.

/* eslint-disable @typescript-eslint/no-explicit-any -- fakes */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  search: {} as Record<string, unknown>,
  invites: [] as any[],
  createOrgInvite: vi.fn(),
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
vi.mock("@/lib/users.functions", () => ({
  listOrgUsers: async () => ({ users: [] }),
  listStaffAddresses: async () => ({ staff: [] }),
  listOrgInvites: async () => ({ invites: h.invites }),
  createOrgInvite: h.createOrgInvite,
  changeUserRole: vi.fn(),
  setStaffActive: vi.fn(),
  setStaffRouting: vi.fn(),
  setStaffAddresses: vi.fn(),
  revokeOrgInvite: vi.fn(),
  resendOrgInvite: vi.fn(),
  ROLES_A_CALLER_MAY_GRANT: { owner: ["owner", "office_manager", "dispatcher", "tech"] },
}));
vi.mock("@/hooks/useMyRole", () => ({
  useMyRole: () => ({ role: "owner", isLoading: false }),
  usePermissions: () => ({ can: () => true, isLoading: false }),
}));
vi.mock("@/components/CommercialOnly", () => ({ useRoleLabel: () => (r: string) => r }));
vi.mock("@/lib/settings-prefetch", () => ({ prefetchUsersPage: () => {} }));
vi.mock("@/lib/geocode.functions", () => ({ lookupAddressPoint: vi.fn() }));
vi.mock("@/components/AddressAutocomplete", () => ({ AddressAutocomplete: () => null }));
vi.mock("@/components/settings/StaffSkills", () => ({ StaffSkills: () => null }));
vi.mock("@/components/settings/WalkerDogCap", () => ({ WalkerDogCap: () => null }));
vi.mock("@/components/settings/RouteEndLabel", () => ({
  RouteEndLabelText: () => null,
  RouteStartLabelText: () => null,
  useRouteEndPlaceholder: () => "",
}));
vi.mock("@/hooks/useOnboardingStatus", () => ({ invalidateOnboardingStatus: async () => {} }));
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

import { Route as Users } from "@/routes/_authenticated/settings.users";
import { Route as GetStarted } from "@/routes/get-started";

const page = (r: unknown) => (r as { options: { component: () => ReactNode } }).options.component;
let root: Root;
let host: HTMLElement;

async function settle() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}
async function mount(route: unknown) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(page(route))));
  });
  await settle();
}
const input = (sel: string) => {
  const el = host.querySelector<HTMLInputElement>(sel);
  if (!el) throw new Error(`no ${sel} on screen:\n${host.textContent}`);
  return el;
};
function type(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function send() {
  const form = input('input[type="email"]').form!;
  await act(async () => form.requestSubmit());
  await settle();
}
const copyButtons = () =>
  [...host.querySelectorAll("button")].filter((b) => b.textContent === "Copy link");

const LINK = "https://app.test/invite/abc";
const row = (id: string, email: string, invitee_name: string | null = null) => ({
  id,
  email,
  invitee_name,
  role: "tech",
  status: "pending",
  created_at: new Date().toISOString(),
  expires_at: new Date(Date.now() + 86_400_000 * 14).toISOString(),
  link: LINK + id,
});

beforeEach(() => {
  h.search = {};
  h.invites = [];
  h.createOrgInvite.mockReset();
  h.lookupInviteByToken.mockReset();
  sessionStorage.clear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("Settings › Users & roles: the invite form", () => {
  it("has an optional Name that goes with the invite and then clears", async () => {
    h.createOrgInvite.mockResolvedValue({ id: "n1", link: LINK, emailSent: true });
    await mount(Users);
    const name = input("#invite-name");
    expect(name.required).toBe(false);
    expect(host.querySelector('label[for="invite-name"]')?.textContent).toBe("Name (optional)");
    type(name, "  Jordan Reyes ");
    type(input('input[type="email"]'), "jordan@acme.test");
    await send();
    expect(h.createOrgInvite).toHaveBeenCalledWith({
      data: { email: "jordan@acme.test", role: "tech", name: "Jordan Reyes" },
    });
    expect(input("#invite-name").value).toBe("");
  });

  it("the pending list shows the name beside the address", async () => {
    h.invites = [row("p1", "jordan@acme.test", "Jordan Reyes")];
    await mount(Users);
    expect(host.querySelector("li")?.textContent).toContain("Jordan Reyes · jordan@acme.test");
  });

  it("right after a send, that invite has one Copy link; its row's returns with the card gone", async () => {
    h.invites = [row("n1", "jordan@acme.test"), row("p2", "sam@acme.test")];
    h.createOrgInvite.mockResolvedValue({ id: "n1", link: LINK, emailSent: true });
    await mount(Users);
    expect(copyButtons()).toHaveLength(2);
    type(input('input[type="email"]'), "jordan@acme.test");
    await send();
    const [mine, other] = [...host.querySelectorAll("li")];
    expect(mine.textContent).not.toContain("Copy link");
    expect(other.textContent).toContain("Copy link");
    // The card's and the other invite's.
    expect(copyButtons()).toHaveLength(2);
    const dismiss = [...host.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === "Hide invite link",
    )!;
    await act(async () => dismiss.click());
    expect(host.querySelectorAll("li")[0].textContent).toContain("Copy link");
  });
});

describe("the join screen", () => {
  const found = (invitee_name: string | null) => ({
    ok: true,
    kind: "staff",
    email: "jordan@acme.test",
    role: "tech",
    organization_name: "Acme Scoops",
    invitee_name,
  });
  const nameField = () => {
    const label = [...host.querySelectorAll("label")].find((l) =>
      /your name/i.test(l.textContent ?? ""),
    )!;
    return input(`#${label.htmlFor}`);
  };

  it("starts with the invited name, which the person can change", async () => {
    h.search = { invite: "t".repeat(48) };
    h.lookupInviteByToken.mockResolvedValue(found("Jordan Reyes"));
    await mount(GetStarted);
    expect(nameField().value).toBe("Jordan Reyes");
    type(nameField(), "Jo");
    await settle();
    expect(nameField().value).toBe("Jo");
  });

  it("is empty for an invite with no name", async () => {
    h.search = { invite: "t".repeat(48) };
    h.lookupInviteByToken.mockResolvedValue(found(null));
    await mount(GetStarted);
    expect(nameField().value).toBe("");
  });
});
