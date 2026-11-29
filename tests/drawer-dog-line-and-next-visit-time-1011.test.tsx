// #1011 leftovers from the 2026-11-20 QA sweep:
//   * the visit drawer showed a bare "unknown" under a dog's name;
//   * the client page's "Next visit" line read "Tue, Nov 24 at 200 Test Ave",
//     with no time.

import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: (f: unknown) => f,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: {} },
  isImpersonationTab: () => false,
}));
vi.mock("@/hooks/useOrgToday", () => ({
  useOrgToday: () => "2026-11-24",
  useOrgTimezone: () => "America/Detroit",
}));
vi.mock("@/hooks/useClientTexting", () => ({ useClientTexting: () => true }));
// A business with an address, so the planner's ETA means something (#1011-2).
vi.mock("@/hooks/useStartPoints", () => ({
  useStartPoints: () => ({ orgHasLocation: true, staffWithStart: 0, disposalSites: 0 }),
}));
vi.mock("@/lib/messages.functions", () => ({ listClientMessages: vi.fn() }));

import { SummaryTab } from "@/components/client-detail/SummaryTab";
import { DogsSection } from "@/components/VisitDetailDrawer";
import { drawerDogLine } from "@/lib/drawer-dog-line";

const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>,
  );

/** The words on screen, without tags or React's text-node separators. */
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, "");

describe("the visit drawer's line under a dog's name", () => {
  it("says what is missing instead of a bare 'unknown'", () => {
    expect(drawerDogLine({ breed: null, weight_class: null, temperament: "unknown" })).toBe(
      "Breed not set · Size not set · Temperament unknown",
    );
  });

  it("reads a stored 'unknown' or blank breed and size as not set", () => {
    expect(drawerDogLine({ breed: "unknown", weight_class: " Unknown " })).toBe(
      "Breed not set · Size not set",
    );
    expect(drawerDogLine({ breed: "  ", weight_class: "" })).toBe("Breed not set · Size not set");
  });

  it("shows what is on file as it was written", () => {
    expect(
      drawerDogLine({ breed: "Beagle", weight_class: "medium", temperament: "friendly" }),
    ).toBe("Beagle · medium · Friendly");
  });

  it("renders that way in the drawer's Dogs section", () => {
    const html = wrap(
      <DogsSection
        propertyId="p-1"
        dogs={[
          {
            id: "d-1",
            name: "Biscuit",
            breed: null,
            weight_class: "unknown",
            temperament: "unknown",
          },
        ]}
        showDna={false}
        onChanged={() => undefined}
      />,
    );
    expect(text(html)).toContain("Breed not set · Size not set · Temperament unknown");
    expect(text(html)).not.toMatch(/(^|· )unknown/);
  });
});

const visit = {
  id: "v-1",
  status: "scheduled",
  scheduled_on: "2026-11-24",
  start_time: null as string | null,
  eta_start: null as string | null,
  eta_end: null,
  properties: { street: "200 Test Ave" },
};

function nextVisitLine(...visits: object[]) {
  const html = wrap(
    <SummaryTab
      client={{ id: "c-1", name: "QA" }}
      clientId="c-1"
      properties={[{ id: "p-1", street: "200 Test Ave", boundary: {} }]}
      subscriptions={[]}
      visits={visits as never[]}
      canBill={false}
      onGoToTab={() => undefined}
    />,
  );
  // From the "Next visit" label to the end of its box.
  return text(html.slice(html.indexOf("Next visit"), html.indexOf("No past visits yet")));
}

describe("the client page's Next visit line", () => {
  it("shows a booked start before the address", () => {
    expect(nextVisitLine({ ...visit, start_time: "09:00:00" })).toContain(
      "Tue, Nov 24, 9:00 AM at 200 Test Ave",
    );
  });

  it("calls the route planner's time an ETA, on the business's clock", () => {
    expect(nextVisitLine({ ...visit, eta_start: "2026-11-24T16:15:00Z" })).toContain(
      "Tue, Nov 24, ETA 11:15 AM at 200 Test Ave",
    );
  });

  it("shows the arrival window when that is all there is", () => {
    expect(
      nextVisitLine({
        ...visit,
        subscriptions: { earliest_time: "08:00:00", latest_time: "12:00:00" },
      }),
    ).toContain("Tue, Nov 24, arrival 8:00 AM – 12:00 PM at 200 Test Ave");
    expect(
      nextVisitLine({
        ...visit,
        properties: { street: "200 Test Ave", latest_service_time: "17:00:00" },
      }),
    ).toContain("Tue, Nov 24, arrival by 5:00 PM at 200 Test Ave");
  });

  it("says plainly when the visit has no time", () => {
    const line = nextVisitLine(visit);
    expect(line).toContain("Tue, Nov 24 at 200 Test Ave · No time set");
  });

  it("names the earlier of two visits on one day, and a timed one before an untimed one", () => {
    const line = nextVisitLine(
      { ...visit, id: "v-3" },
      { ...visit, id: "v-2", start_time: "14:00:00" },
      { ...visit, id: "v-1", start_time: "09:00:00" },
    );
    expect(line).toContain("9:00 AM");
    expect(line).not.toContain("No time set");
  });

  const windowOnly = {
    ...visit,
    id: "w-8",
    subscriptions: { earliest_time: "08:00:00", latest_time: "09:00:00" },
  };
  const bookedAt2 = { ...visit, id: "b-14", start_time: "14:00:00" };

  /** The line is the same whichever order the visits arrive in. */
  function expectNext(a: object, b: object, expected: string) {
    expect(nextVisitLine(a, b)).toContain(expected);
    expect(nextVisitLine(b, a)).toContain(expected);
  }

  it("puts a window-only 8–9 AM visit ahead of one booked at 2:00 PM", () => {
    expectNext(windowOnly, bookedAt2, "Tue, Nov 24, arrival 8:00 AM – 9:00 AM at");
  });

  it("keeps a booked start ahead of a later window", () => {
    expectNext({ ...visit, start_time: "07:00:00" }, windowOnly, "Tue, Nov 24, 7:00 AM at");
  });

  it("reads the window on the business's clock against an ETA", () => {
    // 8:00 AM in Detroit is 13:00Z. These ETAs are 7:45 AM and 8:15 AM there,
    // written the way the database returns them.
    expectNext(windowOnly, { ...visit, eta_start: "2026-11-24T12:45:00+00:00" }, "ETA 7:45 AM");
    expectNext(
      windowOnly,
      { ...visit, eta_start: "2026-11-24T13:15:00+00:00" },
      "arrival 8:00 AM – 9:00 AM",
    );
  });

  it("orders two window-only visits by window start", () => {
    expectNext(
      { ...visit, subscriptions: { earliest_time: "13:00:00", latest_time: "14:00:00" } },
      windowOnly,
      "arrival 8:00 AM – 9:00 AM",
    );
  });

  it("orders by the window's latest when it has no earliest", () => {
    const byTen = {
      ...visit,
      subscriptions: { earliest_time: null, latest_time: "10:00:00" },
    };
    expectNext(byTen, bookedAt2, "arrival by 10:00 AM");
    expectNext(byTen, windowOnly, "arrival 8:00 AM – 9:00 AM");
  });

  it("orders by the legacy property window, and by the service's over it", () => {
    const legacy = {
      ...visit,
      properties: { street: "200 Test Ave", earliest_service_time: "10:00:00" },
    };
    expectNext(legacy, bookedAt2, "arrival after 10:00 AM");
    // The property says 6 AM, the service 4 PM: the service's counts.
    const serviceLater = {
      ...visit,
      properties: { street: "200 Test Ave", earliest_service_time: "06:00:00" },
      subscriptions: { earliest_time: "16:00:00", latest_time: null },
    };
    expectNext(serviceLater, bookedAt2, "Tue, Nov 24, 2:00 PM at");
  });

  it("puts a window ahead of a same-day visit with no time", () => {
    expectNext(visit, windowOnly, "arrival 8:00 AM – 9:00 AM");
  });

  it("still orders by day before time", () => {
    const tomorrowWindow = { ...windowOnly, scheduled_on: "2026-11-25" };
    expectNext(tomorrowWindow, bookedAt2, "Tue, Nov 24, 2:00 PM at");
    expectNext(tomorrowWindow, visit, "Tue, Nov 24 at 200 Test Ave · No time set");
  });
});
