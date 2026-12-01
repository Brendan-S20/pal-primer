// @vitest-environment happy-dom
//
// #1098: when one of the reads Settings → Directory is built from failed
// (the profile, its areas, its listed services, or the business's services),
// the loader returned it as empty and the page drew a saveable form. On a
// published listing one "Save, not listed" sent published:false, a new web
// address and no services or areas: it unpublished and wiped the listing.
// With only the areas read failing, "Save and publish" sent areas: [].
//
// The real page and the real loader; only the database and the save request
// are replaced. A failed read must leave the page on its Try again state with
// no Save to press, and no save request sent.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// A chainable stand-in: every method returns the same object.
type Chain = Record<string, unknown>;

type Table =
  | "organizations"
  | "services"
  | "zones"
  | "directory_profiles"
  | "directory_profile_services"
  | "directory_profile_areas";

const h = vi.hoisted(() => ({
  context: { supabase: null as unknown, userId: "user-1" },
  save: vi.fn(async (_arg: unknown) => ({ ok: true })),
}));

vi.mock("@tanstack/react-start", () => ({
  useServerFn: (f: unknown) => f,
  createServerOnlyFn: (fn: unknown) => fn,
  createServerFn: () => {
    const chain: Chain = {};
    chain.validator = () => chain;
    chain.inputValidator = () => chain;
    chain.middleware = () => chain;
    chain.handler =
      (fn: (a: { data: unknown; context: unknown }) => unknown) => (arg?: { data?: unknown }) =>
        fn({ data: arg?.data, context: h.context });
    return chain;
  },
  createMiddleware: () => {
    const chain: Chain = {};
    chain.server = () => chain;
    chain.client = () => chain;
    chain.middleware = () => chain;
    return chain;
  },
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
  // The page asks before leaving unsaved edits (#1122); no router here.
  useBlocker: () => undefined,
  Link: ({ to, children, ...rest }: { to: string; children?: ReactNode }) =>
    createElement("a", { href: to, ...rest }, children),
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/authz.server", () => ({
  resolveCaller: async () => ({ orgId: "org-1", role: "owner" }),
}));
vi.mock("@/lib/texting-hosted-site.functions", () => ({
  getDirectoryTextingLock: async () => null,
}));
vi.mock("@/components/directory/DirectoryPhotosSettings", () => ({
  DirectoryPhotosSettings: () => null,
}));
// The real loader runs; the save is the request this file watches.
vi.mock("@/lib/directory.functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/directory.functions")>()),
  saveMyDirectoryProfile: (arg: unknown) => h.save(arg),
}));

import { getMyDirectoryProfile } from "@/lib/directory.functions";

/** A published listing: one service listed, one named area. */
const ROWS: Record<Table, unknown> = {
  organizations: { name: "Happy Tails Scooping", logo_url: null },
  services: [
    {
      id: "svc-1",
      name: "Weekly scoop",
      service_line: "waste",
      price_unit: "visit",
      base_price_cents: 1500,
      active: true,
    },
  ],
  zones: [{ zip_codes: ["48201"], enabled: true }],
  directory_profiles: {
    slug: "happy-tails",
    published: true,
    display_name: "Happy Tails",
    show_logo: false,
    bio: "Yards kept clean.",
    coverage_zips: ["48201"],
    coverage_cities: ["Detroit"],
    confirmed_at: "2026-11-01T00:00:00Z",
    tagline: "Clean yards, weekly",
    highlights: ["Insured"],
  },
  directory_profile_services: [{ service_id: "svc-1", price_from_cents: 1500, position: 0 }],
  directory_profile_areas: [{ name: "Midtown", zips: ["48201"], position: 0 }],
};

const FAILED = { code: "57014", message: "canceling statement due to statement timeout" };

/** #1049's public contact, read on its own from directory_profiles. */
const CONTACT = { public_email: "hello@happytails.test", public_phone: "+13135550100" };

/** A table whose reads fail, or "contact" for only the public-contact read. */
type Failing = Table | "contact" | null;

function fakeDb(failing: Failing) {
  return {
    from(table: Table) {
      let columns = "";
      const result = () => {
        const isContact = table === "directory_profiles" && columns.includes("public_email");
        if (table === failing || (failing === "contact" && isContact))
          return { data: null, error: FAILED };
        if (isContact) return { data: CONTACT, error: null };
        // The step-7 booking read is a second organizations read.
        if (table === "organizations" && columns.includes("directory_booking_enabled"))
          return {
            data: {
              directory_booking_enabled: false,
              booking_policy_text: null,
              public_signup_enabled: false,
              stripe_connect_charges_enabled: false,
            },
            error: null,
          };
        return { data: ROWS[table], error: null };
      };
      const q: Chain = {
        select: (c: string) => ((columns = c), q),
        eq: () => q,
        order: () => q,
        maybeSingle: () => Promise.resolve(result()),
        then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
          Promise.resolve(result()).then(ok, bad),
      };
      return q;
    },
  };
}

const FAILING_READS: Array<[string, Table]> = [
  ["profile", "directory_profiles"],
  ["areas", "directory_profile_areas"],
  ["listed services", "directory_profile_services"],
  ["services", "services"],
];

describe("Settings → Directory with a failed read (#1098)", () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.save.mockClear();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

  const open = async (failing: Failing) => {
    h.context.supabase = fakeDb(failing);
    const { Route } = await import("@/routes/_authenticated/settings.directory");
    const Page = (Route as unknown as { options: { component: ComponentType } }).options.component;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () =>
      root.render(createElement(QueryClientProvider, { client }, createElement(Page))),
    );
    for (let i = 0; i < 5; i++) await settle();
  };

  const saveButtons = () =>
    Array.from(host.querySelectorAll("button")).filter((b) =>
      /^(Save|Saving)/.test(b.textContent?.trim() ?? ""),
    );
  const button = (label: string) =>
    Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);

  for (const [what, table] of FAILING_READS) {
    it(`a failed ${what} read fails the load, so no save can be sent`, async () => {
      h.context.supabase = fakeDb(table);
      await expect(getMyDirectoryProfile({} as never)).rejects.toThrow(/Nothing was changed/);

      await open(table);
      expect(host.querySelector("[data-settings-load-error]")).not.toBeNull();
      expect(host.textContent).not.toContain("Not listed. Nothing on this page is public");
      expect(host.querySelector("input, textarea")).toBeNull();
      expect(saveButtons()).toEqual([]);

      // Try again, still failing: still no form, still nothing sent.
      const retry = button("Try again");
      expect(retry).toBeDefined();
      await act(async () => retry!.click());
      for (let i = 0; i < 3; i++) await settle();
      expect(host.querySelector("[data-settings-load-error]")).not.toBeNull();
      expect(saveButtons()).toEqual([]);
      expect(h.save).not.toHaveBeenCalled();
    });
  }

  it("a normal load draws the published listing and saves it whole", async () => {
    await open(null);
    expect(host.querySelector("[data-settings-load-error]")).toBeNull();
    const save = button("Save and publish");
    expect(save).toBeDefined();
    expect(save!.disabled).toBe(false);
    await act(async () => save!.click());
    await settle();
    expect(h.save).toHaveBeenCalledTimes(1);
    const sent = (h.save.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(sent).toMatchObject({
      published: true,
      slug: "happy-tails",
      displayName: "Happy Tails",
      services: [{ serviceId: "svc-1", priceFromCents: 1500 }],
      areas: [{ name: "Midtown", zips: ["48201"] }],
      coverageZips: ["48201"],
      publicEmail: CONTACT.public_email,
      publicPhone: CONTACT.public_phone,
    });
  });

  // #1049's public contact: its read failing alone keeps the rest of the form
  // (main's existing behaviour), but the save must leave the contact alone,
  // never send it blank. Nothing else in the listing is lost either.
  it("a failed public-contact read saves the listing without touching the contact", async () => {
    await open("contact");
    expect(host.querySelector("[data-settings-load-error]")).toBeNull();
    expect(host.textContent).toContain(
      "Your public contact couldn't load. Saving won't change it.",
    );
    const save = button("Save and publish");
    expect(save).toBeDefined();
    await act(async () => save!.click());
    await settle();
    expect(h.save).toHaveBeenCalledTimes(1);
    const sent = (h.save.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(sent).not.toHaveProperty("publicEmail");
    expect(sent).not.toHaveProperty("publicPhone");
    expect(sent).toMatchObject({
      published: true,
      slug: "happy-tails",
      services: [{ serviceId: "svc-1", priceFromCents: 1500 }],
      areas: [{ name: "Midtown", zips: ["48201"] }],
    });
  });

  it("a failed profile read fails the load before any contact can be saved or cleared", async () => {
    // The contact is read from the same row; a profile failure must not
    // reach a form whose blank contact fields could be sent.
    await open("directory_profiles");
    expect(host.querySelector("#dir-public-email, #dir-public-phone")).toBeNull();
    expect(saveButtons()).toEqual([]);
    expect(h.save).not.toHaveBeenCalled();
  });
});
