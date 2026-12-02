// @vitest-environment happy-dom
//
// #1002: one failed read of the saved public contact loaded both fields blank,
// and the owner's next Save wrote those blanks over the published email and
// phone and reported success.
//
// Driven through the real Settings → Directory page, the real load handler and
// the real Save handler, against a database that keeps what is written to it.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ORG = "10020000-0000-4000-8000-0000000000aa";
const SERVICE = "10020000-0000-4000-8000-0000000000b1";
const STORED = { public_email: "hello@acme.com", public_phone: "+13135550142" };

const h = vi.hoisted(() => ({
  sb: null as unknown,
  admin: null as unknown,
  toasts: [] as string[],
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate: (d: unknown) => unknown = (d) => d;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a builder stand-in
    const b: any = {
      middleware: () => b,
      inputValidator: (v: (d: unknown) => unknown) => ((validate = v), b),
      handler:
        (fn: (ctx: { data: unknown; context: unknown }) => unknown) =>
        async (opts: { data?: unknown; context?: unknown } = {}) =>
          fn({ data: validate(opts.data), context: opts.context ?? {} }),
    };
    return b;
  },
  // In the browser this is the network hop; here it calls the handler.
  useServerFn:
    (fn: (opts: unknown) => unknown) =>
    (opts: { data?: unknown } = {}) =>
      fn({ ...opts, context: { supabase: h.sb, userId: "u" } }),
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
  // The page asks before leaving unsaved edits (#1122); no router here.
  useBlocker: () => undefined,
  Link: () => null,
}));
vi.mock("sonner", () => ({
  toast: {
    success: (m: string) => h.toasts.push(`ok: ${m}`),
    error: (m: string) => h.toasts.push(`error: ${m}`),
  },
}));
vi.mock("@/components/directory/DirectoryPhotosSettings", () => ({
  DirectoryPhotosSettings: () => null,
}));
vi.mock("@/lib/texting-hosted-site.functions", () => ({
  getDirectoryTextingLock: async () => null,
}));
vi.mock("@/lib/texting-hosted-site.server", () => ({ directoryLockFor: async () => null }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/authz.server", () => ({
  resolveCaller: async () => ({ orgId: "10020000-0000-4000-8000-0000000000aa", role: "owner" }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return h.admin;
  },
}));

import { Route } from "@/routes/_authenticated/settings.directory";

type Result = { data: unknown; error: { message: string; code: string } | null };

function database() {
  const state = {
    contact: { ...STORED },
    /** Which directory_profiles read fails while set. */
    failRead: null as null | "contact" | "profile",
    rpcs: [] as string[],
  };
  const profile = {
    slug: "acme-scoop",
    published: false,
    display_name: "Acme",
    show_logo: false,
    bio: null,
    coverage_zips: ["48201"],
    coverage_cities: [],
    confirmed_at: null,
    tagline: null,
    highlights: [],
  };
  const lists: Record<string, unknown[]> = {
    services: [
      {
        id: SERVICE,
        name: "Weekly scoop",
        service_line: "pet_waste",
        price_unit: "visit",
        base_price_cents: 1500,
        active: true,
      },
    ],
    directory_profile_services: [{ service_id: SERVICE, price_from_cents: 1500, position: 0 }],
    zones: [],
    directory_profile_areas: [],
  };
  const chain = (table: string) => {
    let columns = "";
    const one = (): Result => {
      if (table === "organizations") return { data: { name: "Acme" }, error: null };
      if (table !== "directory_profiles") return { data: null, error: null };
      const kind = columns === "public_email, public_phone" ? "contact" : "profile";
      if (state.failRead === kind && (kind === "contact" || columns.includes("tagline")))
        return { data: null, error: { message: "x", code: "XX000" } };
      return { data: kind === "contact" ? { ...state.contact } : profile, error: null };
    };
    const c = {
      select: (s: string) => ((columns = s), c),
      eq: () => c,
      order: () => c,
      maybeSingle: async () => one(),
      then: (ok: (v: Result) => unknown, bad?: (e: unknown) => unknown) =>
        Promise.resolve({ data: lists[table] ?? [], error: null }).then(ok, bad),
    };
    return c;
  };
  const sb = {
    from: chain,
    rpc: async (name: string, a: Record<string, unknown>) => {
      state.rpcs.push(name);
      if (name === "set_directory_public_contact") {
        if (a._change_email) state.contact.public_email = a._email as string;
        if (a._change_phone) state.contact.public_phone = a._phone as string;
      }
      return { data: null, error: null };
    },
  };
  return { sb, state };
}

let host: HTMLElement;
let root: Root;
let client: QueryClient;

async function settle() {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
}
async function open() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Page = (Route as unknown as { options: { component: ComponentType } }).options.component;
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client }, createElement(Page)));
  });
  await settle();
}
const field = (id: string) => host.querySelector<HTMLInputElement>(`#${id}`)!;
async function clickSave() {
  const button = [...host.querySelectorAll("button")].find(
    (b) => b.textContent === "Save, not listed",
  )!;
  expect(button.disabled).toBe(false);
  await act(async () => {
    button.click();
  });
  await settle();
}

beforeEach(() => {
  h.toasts.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 })),
  );
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Settings → Directory when the saved contact cannot be read", () => {
  // #1098: a failed profile read now fails the whole load (the page shows Try
  // again, with no fields and no Save), so only the contact read can fail into
  // a form. A failed profile read is pinned below and in
  // tests/a-failed-directory-read-cannot-unpublish-the-listing.test.tsx.
  for (const failRead of ["contact"] as const) {
    it(`a failed ${failRead} read, then Save, leaves the published contact as it was`, async () => {
      const db = database();
      h.sb = db.sb;
      h.admin = db.sb;
      db.state.failRead = failRead;
      await open();
      expect(field("dir-public-email").value).toBe("");
      expect(field("dir-public-phone").value).toBe("");

      await clickSave();

      expect(db.state.contact).toEqual(STORED);
      expect(db.state.rpcs).toContain("set_directory_profile");
      expect(db.state.rpcs).not.toContain("set_directory_public_contact");
      expect(h.toasts).toEqual(["ok: Saved. Not listed."]);
      // Still unread after the refetch that follows a save.
      expect(field("dir-public-email").disabled).toBe(true);
      expect(field("dir-public-phone").disabled).toBe(true);
      expect(host.textContent).toContain("Your public contact couldn't load.");
    });
  }

  it("a failed profile read shows Try again, with no Save, and writes nothing", async () => {
    const db = database();
    h.sb = db.sb;
    h.admin = db.sb;
    db.state.failRead = "profile";
    await open();
    expect(host.querySelector("[data-settings-load-error]")).not.toBeNull();
    expect(host.querySelector("#dir-public-email, #dir-public-phone")).toBeNull();
    expect([...host.querySelectorAll("button")].map((b) => b.textContent)).not.toContain(
      "Save, not listed",
    );
    expect(db.state.rpcs).toEqual([]);
    expect(db.state.contact).toEqual(STORED);
  });

  it("a later successful read fills the fields, and Save keeps them", async () => {
    const db = database();
    h.sb = db.sb;
    h.admin = db.sb;
    db.state.failRead = "contact";
    await open();
    expect(field("dir-public-email").value).toBe("");

    db.state.failRead = null;
    await act(async () => {
      await client.refetchQueries({ queryKey: ["my-directory-profile"] });
    });
    await settle();

    expect(field("dir-public-email").value).toBe(STORED.public_email);
    expect(field("dir-public-phone").value).toBe(STORED.public_phone);
    expect(field("dir-public-email").disabled).toBe(false);
    expect(host.textContent).not.toContain("couldn't load");
    await clickSave();
    expect(db.state.contact).toEqual(STORED);
  });
});

// #1122: the Save button says where the listing stands.
describe("Settings → Directory save status", () => {
  const status = () =>
    [...host.querySelectorAll("button")]
      .find((b) => b.textContent === "Save, not listed")
      ?.parentElement?.querySelector('[role="status"]')?.textContent ?? "";

  it("reads Unsaved changes after an edit and Saved once the stored contact is back", async () => {
    const db = database();
    h.sb = db.sb;
    h.admin = db.sb;
    await open();
    expect(status()).toBe("");
    const phone = field("dir-public-phone");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(phone, "+13135550199");
      phone.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(status()).toBe("Unsaved changes");
    await clickSave();
    expect(db.state.contact.public_phone).toBe("+13135550199");
    expect(status()).toBe("Saved");
  });
});
