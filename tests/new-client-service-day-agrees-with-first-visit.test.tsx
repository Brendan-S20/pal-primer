// @vitest-environment happy-dom
/* eslint-disable @typescript-eslint/no-explicit-any -- mocks at the module edge */
// #1059: with no pick, Service day is the First visit's weekday. A restored
// draft whose start day has passed gets a new First visit, so its picked days
// follow the #1014 rule: kept only if they still include that weekday.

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
  addressSearchStatus: async () => ({ enabled: false }),
  autocompleteAddress: async () => ({ suggestions: [] }),
  resolveAddress: async () => null,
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

let root: Root;
let host: HTMLDivElement;

const tick = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const settle = async () => {
  for (let i = 0; i < 5; i++) await tick();
};
async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const Page = (Route as any).options.component;
  await act(async () =>
    root.render(createElement(QueryClientProvider, { client }, createElement(Page))),
  );
  await settle();
}
async function unmount() {
  await act(async () => root.unmount());
  host.remove();
}
const el = (selector: string) => host.querySelector(selector) as HTMLInputElement | null;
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
async function toPlan() {
  await type(el("#dn")!, "Jane Doe");
  for (let i = 0; i < 6 && !el("#started-on"); i++) {
    if (el("#st")) {
      for (const [id, v] of [
        ["#st", "2 Woodward Ave"],
        ["#ci", "Detroit"],
        ["#rg", "MI"],
        ["#pc", "48226"],
      ])
        await type(el(id)!, v);
    }
    const dog = [...host.querySelectorAll("label")].find((l) => l.textContent?.trim() === "Name");
    if (dog)
      await type(
        (document.getElementById(dog.htmlFor) ??
          dog.parentElement!.querySelector("input")) as HTMLInputElement,
        "Bailey",
      );
    await click("Continue");
  }
  expect(el("#started-on")).not.toBeNull();
}

const SERVICE_DAY = "fieldset";
const WALK_DAYS = '[aria-labelledby="nc-weekdays-label"]';
async function savedPlan() {
  // No zone or standard price in these fixtures, so the owner types one.
  const label = [...host.querySelectorAll("label")].find((l) =>
    l.textContent?.startsWith("Price per visit"),
  )!;
  await type(
    (document.getElementById(label.htmlFor) ??
      label.parentElement!.querySelector("input")) as HTMLInputElement,
    "25",
  );
  await click("Create client");
  const { startedOn, preferredWeekdays, weekdays } = h.sent.at(-1).subscription;
  return { startedOn, preferredWeekdays, weekdays };
}
const on = (scope = SERVICE_DAY) => [
  ...new Set(
    buttons(scope)
      .filter((b) => b.getAttribute("aria-pressed") === "true")
      .map((b) => b.textContent?.trim()),
  ),
];
const firstVisit = () => el("#started-on")!.value;

beforeEach(() => {
  localStorage.clear();
  h.walks = false;
  h.sent = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-25T15:00:00Z")); // Wednesday in Detroit
});
afterEach(async () => {
  await unmount();
  vi.useRealTimers();
});

describe("with no pick, Service day is the First visit's weekday (#1059)", () => {
  it("follows the default, Today, Tomorrow and the date field", async () => {
    await mount();
    await toPlan();
    expect([firstVisit(), on()]).toEqual(["2026-11-26", ["Thu"]]);
    await click("Today");
    expect([firstVisit(), on()]).toEqual(["2026-11-25", ["Wed"]]);
    expect(await savedPlan()).toEqual({ startedOn: "2026-11-25", preferredWeekdays: [3] });
  });

  it("still follows after an untouched draft is restored a day later", async () => {
    await mount();
    await toPlan();
    await unmount();
    vi.setSystemTime(new Date("2026-11-27T15:00:00Z")); // Friday
    await mount();
    await click("Today");
    expect([firstVisit(), on()]).toEqual(["2026-11-27", ["Fri"]]);
  });
});

describe("a restored draft whose start day has passed (#1059)", () => {
  it("drops a Service day that no longer includes the new First visit", async () => {
    await mount();
    await toPlan();
    await click("Mon", SERVICE_DAY);
    await unmount();
    vi.setSystemTime(new Date("2026-11-27T15:00:00Z")); // Friday; kept start was Thursday
    await mount();
    expect([firstVisit(), on()]).toEqual(["2026-11-28", ["Sat"]]);
    expect(await savedPlan()).toEqual({ startedOn: "2026-11-28", preferredWeekdays: [6] });
  });

  it("drops a walk plan's Days each week the same way", async () => {
    h.walks = true;
    await mount();
    await toPlan();
    await click("Mon", WALK_DAYS);
    await unmount();
    vi.setSystemTime(new Date("2026-11-27T15:00:00Z"));
    await mount();
    expect([firstVisit(), on(WALK_DAYS)]).toEqual(["2026-11-28", ["Sat"]]);
  });

  it("keeps picked days that include the new First visit's weekday", async () => {
    h.walks = true;
    await mount();
    await toPlan();
    await click("Sat", WALK_DAYS);
    await unmount();
    vi.setSystemTime(new Date("2026-11-27T15:00:00Z"));
    await mount();
    expect(on(WALK_DAYS)).toEqual(["Thu", "Sat"]);
  });

  it("keeps a pick untouched while its start day is still ahead", async () => {
    await mount();
    await toPlan();
    await click("Mon", SERVICE_DAY);
    await unmount();
    await mount();
    expect([firstVisit(), on()]).toEqual(["2026-11-26", ["Mon"]]);
  });
});
