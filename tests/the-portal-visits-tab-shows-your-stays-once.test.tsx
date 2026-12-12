// The Visits tab mounted the stays timeline above AND below the training card,
// so a sitting customer saw "Your stays" twice, each with its own
// "Pay deposit" button.
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const q = (data: unknown) => ({
  data,
  isPending: false,
  isError: false,
  isFetching: false,
  refetch: vi.fn(),
});

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
  Link: ({ children }: { children?: unknown }) => createElement("a", null, children as never),
}));
vi.mock("@tanstack/react-start", async (importActual) => ({
  ...(await importActual<typeof import("@tanstack/react-start")>()),
  useServerFn: (fn: unknown) => fn,
}));
// The only read left on the page once the sibling cards are stubbed: stays.
vi.mock("@tanstack/react-query", async (importActual) => ({
  ...(await importActual<typeof import("@tanstack/react-query")>()),
  useQuery: () =>
    q({
      offered: true,
      currency: "usd",
      stays: [
        {
          id: "stay-1",
          serviceName: "Drop-in visits",
          kind: "drop_in",
          startsOn: "2026-12-20",
          endsOn: "2026-12-22",
          status: "requested",
          depositDue: true,
          depositInvoiceId: "inv-1",
          depositCents: 2500,
          visits: [],
        },
      ],
    }),
}));
vi.mock("@/lib/launch-copy", () => ({ useLaunchCopy: () => (s: string) => s }));
vi.mock("@/lib/portal-ui", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/portal-ui")>()),
  usePortalCtx: () => ({
    token: "t",
    slug: "s",
    verified: true,
    clientQ: q({ account_type: "residential" }),
    visitsQ: q([]),
    historyQ: q([]),
    subsQ: q([]),
    requestsQ: q([]),
    concernMut: { isPending: false },
  }),
  usePortalTimezone: () => "America/Detroit",
  ServiceHistorySection: () => null,
}));
vi.mock("@/components/portal/TrainingCard", () => ({ TrainingCard: () => null }));
vi.mock("@/components/portal/WalkReports", () => ({
  usePortalWalks: () => ({ reports: [], upcomingWindows: {} }),
  WalkReportsSection: () => null,
}));

import { Route } from "@/routes/portal.$slug.$token.visits";

describe("the portal Visits tab", () => {
  it("shows Your stays, and its deposit button, once", () => {
    const Page = (Route as unknown as { options: { component: () => null } }).options.component;
    const html = renderToStaticMarkup(createElement(Page));
    expect(html.split("Your stays").length - 1).toBe(1);
    expect(html.split("Pay deposit").length - 1).toBe(1);
  });
});
