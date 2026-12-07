// @vitest-environment happy-dom
/* eslint-disable @typescript-eslint/no-explicit-any -- mocks at the module edge */
// #1229: picking "100 Renaissance Center" on the new-client form left City,
// State and ZIP empty. Google names a building's road differently from the
// building, and the pick was refused whole. The real form, property drawer and
// Google provider run here; only Google's replies are faked, and their shape is
// inferred, not captured from the live API.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ walks: false, sent: [] as any[] }));
vi.mock("@tanstack/react-start", () => {
  const builder = () => {
    const b: any = {};
    for (const k of ["middleware", "inputValidator", "validator", "server", "client"])
      b[k] = () => b;
    b.handler = () => async () => ({});
    return b;
  };
  return {
    useServerFn: (f: unknown) => f,
    createServerFn: builder,
    createMiddleware: builder,
    createServerOnlyFn: (f: unknown) => f,
    createIsomorphicFn: () => ({
      server: () => ({ client: (f: unknown) => f }),
      client: (f: unknown) => ({ server: () => f }),
    }),
  };
});
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options, useSearch: () => ({}) }),
  Link: (p: { children?: unknown }) => p.children,
  useNavigate: () => () => {},
}));
vi.mock("@/lib/org.functions", () => ({
  getMyOrg: async () => ({ organization: { id: "o1", timezone: "America/Detroit" } }),
}));
vi.mock("@/lib/address.functions", () => ({
  addressSearchStatus: async () => ({ enabled: true }),
  autocompleteAddress: async () => ({
    suggestions: [
      { id: "place-100", mainText: "100 Renaissance Center", secondaryText: "Detroit, MI, USA" },
    ],
  }),
  // What the server function does with the provider (its auth and zone lookup
  // aside): pass the request on, and refuse when no address comes back.
  resolveAddress: async ({ data }: any) => {
    const { googlePlacesProvider } = await import("@/lib/address/google-places.server");
    const address = await googlePlacesProvider.details(data.placeId, {
      allowMissingZip: data.allowMissingZip,
      suggestion: { mainText: data.mainText, secondaryText: data.secondaryText },
    });
    if (!address) throw new Error("Couldn't load that address. Enter it manually instead.");
    return { address, zoneId: null, zoneName: null };
  },
}));
vi.mock("@/lib/geocode.functions", () => ({ lookupAddressPoint: async () => ({ geo: null }) }));
vi.mock("@/lib/clients.functions", () => ({
  onboardClient: async (args: { data: unknown }) => {
    h.sent.push(args.data);
    return {};
  },
  getInternalQuote: async () => ({}),
}));
vi.mock("@/lib/first-cleanup.functions", () => ({
  getFirstCleanupPricing: async () => ({ pricing: null }),
}));
vi.mock("@/lib/leads.functions", () => ({
  getLeadForConversion: async () => null,
  linkLeadToExistingClient: async () => ({}),
}));
vi.mock("@/lib/quotes.functions", () => ({
  getQuote: async () => null,
  markQuoteConverted: async () => ({}),
}));
vi.mock("@/lib/notifications.functions", () => ({ getEmailSendStatus: async () => ({}) }));
vi.mock("@/lib/email-settings.functions", () => ({ getEmailSettings: async () => ({}) }));
vi.mock("@/lib/services.functions", () => ({
  listServices: async () => ({
    services: h.walks
      ? [
          {
            id: "walk",
            name: "30-minute walk",
            service_line: "dog_walking",
            active: true,
            base_price_cents: 2500,
            duration_minutes: 30,
            created_at: "2026-11-01T00:00:00Z",
          },
        ]
      : [],
  }),
}));
vi.mock("@/lib/offline/action-owner", () => ({ resolveOfflineUserId: async () => "u1" }));
vi.mock("@/hooks/useMyRole", () => ({
  useMyRole: () => ({ orgId: "o1" }),
  usePermissions: () => ({ can: () => true }),
}));
vi.mock("@/components/CommercialOnly", () => ({
  useServiceLines: () => ({
    petWaste: !h.walks,
    lines: [h.walks ? "dog_walking" : "pet_waste"],
    known: true,
  }),
  usePickerLines: () => undefined,
}));
vi.mock("@/components/BoundarySketch", () => ({
  BoundarySketch: () => null,
  formatArea: () => "",
}));

const { Route } = await import("@/routes/_authenticated/clients.new");
const { PropertyDrawer } = await import("@/components/client-detail/PropertyDrawer");
const { addressFromPlace } = await import("@/lib/address/from-place");
// Loaded up front so the first pick does not wait on a cold import.
await import("@/lib/address/google-places.server");

let root: Root;
let host: HTMLDivElement;

const tick = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const settle = async () => {
  for (let i = 0; i < 5; i++) await tick();
};
async function mount(node?: any) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const Page = (Route as any).options.component;
  await act(async () =>
    root.render(createElement(QueryClientProvider, { client }, node ?? createElement(Page))),
  );
  await settle();
}
async function unmount() {
  if (!host?.isConnected) return; // a test that rendered nothing
  await act(async () => root.unmount());
  host.remove();
}
// The drawer renders in a portal, so look in the whole document.
const el = (selector: string) => document.querySelector(selector) as HTMLInputElement | null;
const buttons = (scope = "") => [...host.querySelectorAll<HTMLButtonElement>(`${scope} button`)];
async function click(text: string, scope = "") {
  const b = buttons(scope).find((x) => x.textContent?.trim() === text);
  if (!b) throw new Error(`no "${text}" button`);
  await act(async () => b.click());
  await settle();
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
}
const part = (type: string, longText: string, shortText = longText) => ({
  types: [type],
  longText,
  shortText,
});
/** The road is not the building's name, and the place's own line has no number. */
const building = (zip: boolean) => ({
  addressComponents: [
    part("route", "Renaissance Drive West", "Renaissance Dr W"),
    part("locality", "Detroit"),
    part("administrative_area_level_1", "Michigan", "MI"),
    ...(zip ? [part("postal_code", "48243")] : []),
  ],
  formattedAddress: `Renaissance Dr W, Detroit, MI${zip ? " 48243" : ""}, USA`,
});
const google = (zip: boolean) => vi.stubGlobal("fetch", async () => Response.json(building(zip)));

const NEW_CLIENT = ["#st", "#ci", "#rg", "#pc"];
const DRAWER = ["#pd-street", "#pd-city", "#pd-region", "#pd-zip"];
const values = (ids: string[]) => ids.map((id) => el(id)!.value);
const said = () =>
  [...document.querySelectorAll('[role="status"]')].map((n) => n.textContent ?? "").join("");

async function pick(street: string) {
  await act(async () => el(street)!.focus());
  await type(el(street)!, "100 Renaissance Center");
  await act(async () => new Promise((r) => setTimeout(r, 400))); // search debounce
  const option = document.querySelector('[role="option"]');
  expect(option).not.toBeNull();
  await act(async () => {
    option!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  });
  await settle();
}
async function openPropertyStep() {
  await mount();
  await type(el("#dn")!, "Jane Doe");
  for (let i = 0; i < 3 && !el("#st"); i++) await click("Continue");
}
const openDrawer = (property: object | null = null) =>
  mount(
    createElement(PropertyDrawer, {
      open: true,
      onClose: () => {},
      clientId: "c1",
      client: { account_type: "residential" },
      property,
    } as any),
  );

beforeEach(() => {
  vi.stubEnv("GOOGLE_PLACES_API_KEY", "test-key");
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(async () => {
  await unmount();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe.each([
  ["new client", openPropertyStep, NEW_CLIENT],
  ["property drawer", () => openDrawer(), DRAWER],
])("%s address (#1229)", (_name, open, ids) => {
  const [street, city, , zip] = ids;

  it("a pick fills street, city, state and ZIP", async () => {
    google(true);
    await open();
    await pick(street);
    expect(values(ids)).toEqual(["100 Renaissance Center", "Detroit", "MI", "48243"]);
    expect(said()).not.toContain("ZIP");
  });

  it("a place with no ZIP fills the rest and asks for it", async () => {
    google(false);
    await open();
    await pick(street);
    expect(values(ids)).toEqual(["100 Renaissance Center", "Detroit", "MI", ""]);
    expect(said()).toContain("Add the ZIP.");
    await type(el(zip)!, "48243");
    expect(said()).not.toContain("Add the ZIP.");
  });

  it("typing by hand keeps what was typed", async () => {
    google(true);
    await open();
    const typed = ["12 Oak Ave", "Lansing", "MI", "48933"];
    for (const [i, id] of ids.entries()) await type(el(id)!, typed[i]);
    expect(values(ids)).toEqual(typed);
  });

  it("each field can be edited after a pick without changing the others", async () => {
    google(true);
    await open();
    await pick(street);
    await type(el(city)!, "Highland Park");
    await type(el(zip)!, "48203");
    expect(values(ids)).toEqual(["100 Renaissance Center", "Highland Park", "MI", "48203"]);
    await type(el(street)!, "101 Renaissance Center");
    expect(values(ids)).toEqual(["101 Renaissance Center", "Highland Park", "MI", "48203"]);
  });
});

describe("editing a saved property (#1229)", () => {
  it("a refused pick does not keep the old city, state and ZIP", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        ...building(true),
        addressComponents: [
          part("route", "Renaissance Drive West"),
          part("locality", "Warren"),
          part("administrative_area_level_1", "Michigan", "MI"),
        ],
      }),
    );
    await openDrawer({
      id: "p1",
      street: "1 Old Road",
      city: "Chicago",
      region: "IL",
      postal_code: "60610",
    });
    await pick("#pd-street");
    expect(values(DRAWER)).toEqual(["100 Renaissance Center", "", "", ""]);
    expect(said()).toContain("type the city, state and ZIP");
  });
});

describe("what a named building does and does not allow", () => {
  const row = (mainText: string, secondaryText = "Detroit, MI, USA") =>
    addressFromPlace({ ...building(true), suggestion: { mainText, secondaryText } });

  it("a one-line field gets the house number in its line", () => {
    expect(row("100 Renaissance Center").formatted).toBe(
      "100 Renaissance Center, Detroit, MI 48243",
    );
  });

  it("a row for another city, or for another road, is still refused", () => {
    expect(row("100 Renaissance Center", "Warren, MI, USA").street).toBe("");
    expect(row("100 Brush Street").street).toBe("");
    expect(row("100 Brush St NW").street).toBe("");
  });

  it("a road with no usual ending is not taken for a building", () => {
    const woodward = {
      addressComponents: [
        part("route", "Woodward Avenue", "Woodward Ave"),
        part("locality", "Detroit"),
        part("administrative_area_level_1", "Michigan", "MI"),
        part("postal_code", "48226"),
      ],
      formattedAddress: "Woodward Ave, Detroit, MI 48226, USA",
    };
    for (const mainText of ["100 Broadway", "100 Maple Ridge", "100 County Road 12"]) {
      const got = addressFromPlace({
        ...woodward,
        suggestion: { mainText, secondaryText: "Detroit, MI, USA" },
      });
      expect(got.street, mainText).toBe("");
    }
  });

  it("each building word is accepted, in any case", () => {
    for (const word of ["Center", "PLAZA", "tower", "Building", "Mall"])
      expect(row(`100 Renaissance ${word}`).street).toBe(`100 Renaissance ${word}`);
  });
});
