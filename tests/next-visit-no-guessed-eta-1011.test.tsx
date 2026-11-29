// #1011 item 2, the last surface: with no real start point, the client page's
// "Next visit" line still showed the planner's ETA, measured from a guess.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { StartPoints } from "@/lib/start-point";

let startPoints: StartPoints | undefined;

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
vi.mock("@/hooks/useStartPoints", () => ({ useStartPoints: () => startPoints }));
vi.mock("@/lib/messages.functions", () => ({ listClientMessages: vi.fn() }));

import { SummaryTab } from "@/components/client-detail/SummaryTab";

const none: StartPoints = { orgHasLocation: false, staffWithStart: 0, disposalSites: 0 };

const unbooked = {
  id: "v-1",
  status: "scheduled",
  scheduled_on: "2026-11-24",
  start_time: null as string | null,
  // 11:15 AM in Detroit.
  eta_start: "2026-11-24T16:15:00Z" as string | null,
  eta_end: null,
  properties: { street: "200 Test Ave" },
};
const windowed = {
  ...unbooked,
  subscriptions: { earliest_time: "13:00:00", latest_time: "15:00:00" },
};

function nextVisitLine(...visits: object[]) {
  const html = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <SummaryTab
        client={{ id: "c-1", name: "QA" }}
        clientId="c-1"
        properties={[{ id: "p-1", street: "200 Test Ave", boundary: {} }]}
        subscriptions={[]}
        visits={visits as never[]}
        canBill={false}
        onGoToTab={() => undefined}
      />
    </QueryClientProvider>,
  );
  return html
    .slice(html.indexOf("Next visit"), html.indexOf("No past visits yet"))
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]+>/g, "");
}

beforeEach(() => {
  startPoints = none;
});

describe("Next visit with no start point", () => {
  it("shows an unbooked visit's date and address, and no ETA", () => {
    const line = nextVisitLine(unbooked);
    expect(line).toContain("Tue, Nov 24 at 200 Test Ave · No time set");
    expect(line).not.toContain("ETA");
    expect(line).not.toContain("11:15");
  });

  it("keeps the arrival window", () => {
    const line = nextVisitLine(windowed);
    expect(line).toContain("Tue, Nov 24, arrival 1:00 PM – 3:00 PM at 200 Test Ave");
    expect(line).not.toContain("ETA");
  });

  it("keeps a booked visit's booked time", () => {
    const line = nextVisitLine({ ...windowed, start_time: "09:00:00" });
    expect(line).toContain("Tue, Nov 24, 9:00 AM at 200 Test Ave");
    expect(line).not.toContain("ETA");
  });

  // A hidden ETA must not decide which visit is named: 11:15 AM would put the
  // 1 PM window ahead of the 12:00 booking.
  it("orders by the window, not by the ETA it no longer shows", () => {
    const noon = { ...unbooked, id: "b-1", start_time: "12:00:00", eta_start: null };
    expect(nextVisitLine(windowed, noon)).toContain("Tue, Nov 24, 12:00 PM at");
    expect(nextVisitLine(noon, windowed)).toContain("Tue, Nov 24, 12:00 PM at");
  });
});

describe("Next visit with a start point", () => {
  it.each([
    ["a business address", { ...none, orgHasLocation: true }],
    ["a technician start address", { ...none, staffWithStart: 1 }],
    ["a dump site", { ...none, disposalSites: 1 }],
  ])("shows the ETA as before with %s", (_, points) => {
    startPoints = points;
    expect(nextVisitLine(windowed)).toContain("Tue, Nov 24, ETA 11:15 AM at 200 Test Ave");
    const noon = { ...unbooked, id: "b-1", start_time: "12:00:00", eta_start: null };
    expect(nextVisitLine(noon, windowed)).toContain("ETA 11:15 AM");
  });
});

// Until the start points arrive (or if they fail to), a visit with no window
// may still turn out to have an ETA, so "No time set" is not yet known.
describe("Next visit while the start points are not loaded", () => {
  beforeEach(() => {
    startPoints = undefined;
  });

  it("shows the date and address, with no ETA and no 'No time set'", () => {
    const line = nextVisitLine(unbooked);
    expect(line).toContain("Tue, Nov 24 at 200 Test Ave");
    expect(line).not.toContain("No time set");
    expect(line).not.toContain("ETA");
    expect(line).not.toContain("11:15");
  });

  it("holds 'No time set' back for a visit with no ETA either", () => {
    expect(nextVisitLine({ ...unbooked, eta_start: null })).not.toContain("No time set");
  });

  it("says 'No time set' once they have loaded and there is no time", () => {
    startPoints = { ...none, orgHasLocation: true };
    expect(nextVisitLine({ ...unbooked, eta_start: null })).toContain("No time set");
  });

  it("still shows a window or a booked time", () => {
    expect(nextVisitLine(windowed)).toContain("arrival 1:00 PM – 3:00 PM at");
    expect(nextVisitLine({ ...windowed, start_time: "09:00:00" })).toContain("9:00 AM at");
  });
});
