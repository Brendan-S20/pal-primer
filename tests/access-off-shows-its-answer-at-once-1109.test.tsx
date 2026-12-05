// @vitest-environment happy-dom
//
// #1109 item 3: after sign-in a turned-off member reached /access-off and read
// "Loading…" for a second, although the shell had already said "off". The page
// now starts on that cached "off" and still lets the fresh read decide:
// active goes on to the app, a failed read never opens anything.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import i18n from "@/lib/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  getMyOrg: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({ options }),
  useNavigate: () => h.navigate,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: "u" } } } }) } },
}));
vi.mock("@/lib/org.functions", () => ({ getMyOrg: () => h.getMyOrg() }));
vi.mock("@/lib/auth-entry.functions", () => ({ leaveBusinessIWasTurnedOffIn: async () => {} }));
vi.mock("@/lib/offline/read-cache", () => ({ clearPersistedReadCaches: () => {} }));
vi.mock("@/lib/sign-out-and-leave", () => ({ signOutAndLeave: async () => {} }));
vi.mock("@/components/PublicShell", () => ({
  PublicShell: ({ children }: { children?: unknown }) =>
    createElement("main", null, children as never),
}));

const { Route } = await import("@/routes/access-off");
const Page = (Route as unknown as { options: { component: () => unknown } }).options
  .component as () => never;

const OFF = { organization: null, accessTurnedOff: { organizationName: "Acme Scoop" } };
let root: Root;
let host: HTMLDivElement;
let qc: QueryClient;

async function mount(cached?: unknown) {
  qc = new QueryClient();
  if (cached) qc.setQueryData(["my-org"], cached);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(
          I18nextProvider,
          { i18n: i18n.cloneInstance({ lng: "en" }) },
          createElement(Page),
        ),
      ),
    ),
  );
}

beforeEach(() => {
  h.getMyOrg.mockReset();
  h.navigate.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("/access-off on arrival", () => {
  it("shows the explanation at once when the shell already knows, while the fresh read is pending", async () => {
    h.getMyOrg.mockReturnValue(new Promise(() => {}));
    await mount(OFF);
    expect(host.textContent).toContain("Ask the owner of Acme Scoop to turn it back on.");
    expect(host.textContent).not.toContain("Loading");
  });

  it("with nothing cached still starts on Loading and then shows the server's answer", async () => {
    h.getMyOrg.mockResolvedValue(OFF);
    await mount();
    expect(host.textContent).toContain("Ask the owner of Acme Scoop");
  });

  it("with nothing cached and a read still pending shows Loading", async () => {
    h.getMyOrg.mockReturnValue(new Promise(() => {}));
    await mount();
    expect(host.textContent).toContain("Loading");
    expect(host.textContent).not.toContain("turn it back on");
  });

  it("a cached off that the server now contradicts goes on to the app", async () => {
    h.getMyOrg.mockResolvedValue({
      organization: { id: "o", role: "tech" },
      accessTurnedOff: null,
    });
    await mount(OFF);
    expect(h.navigate).toHaveBeenCalledWith({ to: "/dashboard", replace: true });
  });

  it("a failed fresh read leaves them on the off screen, never opens the app", async () => {
    h.getMyOrg.mockRejectedValue(new Error("down"));
    await mount(OFF);
    expect(host.textContent).toContain("turn it back on");
    expect(h.navigate).not.toHaveBeenCalled();
  });

  it("an active member with nothing cached is never shown the off screen", async () => {
    h.getMyOrg.mockResolvedValue({
      organization: { id: "o", role: "owner" },
      accessTurnedOff: null,
    });
    await mount();
    expect(host.textContent).not.toContain("turn it back on");
    expect(h.navigate).toHaveBeenCalledWith({ to: "/dashboard", replace: true });
  });
});
