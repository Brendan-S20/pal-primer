// #1011, after #1094: the client's Visits tab said "Anytime" for a visit with
// a planner ETA while the start points were still loading (or had failed),
// then switched to the ETA once they arrived. "Anytime" was a guess; the cell
// now shows a neutral dash until the start points are known.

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
vi.mock("@/hooks/useMyRole", () => ({
  usePermissions: () => ({ can: () => false, role: "owner", loading: false }),
}));
vi.mock("@/components/CommercialOnly", () => ({
  useServiceLines: () => ({ lines: [], known: true }),
}));
// The booking dialogs have their own queries; this file is about the time cell.
vi.mock("@/components/OneOffVisitDialog", () => ({ OneOffVisitDialog: () => null }));
vi.mock("@/components/BookGroomDialog", () => ({ BookGroomDialog: () => null }));
vi.mock("@/hooks/useStartPoints", () => ({ useStartPoints: () => startPoints }));

import { VisitsTab } from "@/components/client-detail/VisitsTab";

const none: StartPoints = { orgHasLocation: false, staffWithStart: 0, disposalSites: 0 };
const located: StartPoints = { ...none, orgHasLocation: true };

const unbooked = {
  id: "v-1",
  status: "scheduled",
  scheduled_on: "2026-11-24",
  property_id: "p-1",
  start_time: null as string | null,
  // 11:15 AM in Detroit.
  eta_start: "2026-11-24T16:15:00Z" as string | null,
  eta_end: "2026-11-24T16:45:00Z" as string | null,
  properties: { street: "200 Test Ave" },
};

function windowCell(v: object) {
  const html = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <VisitsTab visits={[v]} isLoading={false} clientId="c-1" />
    </QueryClientProvider>,
  );
  const row = html.slice(html.indexOf("<tbody"), html.indexOf("</tbody>"));
  return row.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ");
}

beforeEach(() => {
  startPoints = undefined;
});

describe("Visits tab time label while the start points are not loaded", () => {
  it("does not say 'Anytime' for a visit the planner gave an ETA", () => {
    const cell = windowCell(unbooked);
    expect(cell).not.toContain("Anytime");
    expect(cell).not.toContain("11:15");
    expect(cell).toContain("Time not known yet");
  });

  it("shows the ETA once they load with a start point", () => {
    startPoints = located;
    const cell = windowCell(unbooked);
    expect(cell).toContain("11:15 AM - 11:45 AM");
    expect(cell).not.toContain("Time not known yet");
  });

  it("says 'Anytime' once they load with no start point", () => {
    startPoints = none;
    const cell = windowCell(unbooked);
    expect(cell).toContain("Anytime");
    expect(cell).not.toContain("Time not known yet");
  });

  it("says 'Anytime' at once for a visit with no ETA, since nothing can change it", () => {
    expect(windowCell({ ...unbooked, eta_start: null, eta_end: null })).toContain("Anytime");
  });

  it("still shows a booked time or a service window", () => {
    expect(windowCell({ ...unbooked, start_time: "09:00:00", duration_min: 60 })).toContain(
      "9:00 AM - 10:00 AM",
    );
    expect(
      windowCell({
        ...unbooked,
        subscriptions: { earliest_time: "13:00:00", latest_time: "15:00:00" },
      }),
    ).toContain("1:00 PM - 3:00 PM");
  });
});
