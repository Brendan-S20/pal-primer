// #1347: the portal's optional cards (groom reports, walk reports, how we get
// in, book an extra visit, training, vacation hold and frequency change, your
// properties, the add-on catalog) drew nothing, or "No add-ons available yet",
// when their read failed, so a customer could not tell "not offered" from
// "didn't load". Each now shows the portal's own failure line with Retry. A
// card that loaded and is empty or not offered still behaves as before.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const q = (over: Record<string, unknown> = {}) => ({
  data: undefined,
  isLoading: false,
  isPending: false,
  isError: false,
  isFetching: false,
  error: null,
  refetch: vi.fn(),
  ...over,
});
const failed = () => q({ isError: true, error: new Error('relation "x" does not exist') });
const mut = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false });

const state = vi.hoisted(() => ({
  ctx: {} as Record<string, unknown>,
  // By query name: the queryKey without "portal" and the token.
  queries: {} as Record<string, unknown>,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({
    options,
    useParams: () => ({ slug: "s", token: "t" }),
    useSearch: () => ({}),
  }),
  Link: ({ children }: { children?: unknown }) => createElement("a", null, children as never),
  useNavigate: () => vi.fn(),
}));
vi.mock("@tanstack/react-start", async (importActual) => ({
  ...(await importActual<typeof import("@tanstack/react-start")>()),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@/lib/launch-copy", () => ({ useLaunchCopy: () => (s: string) => s }));
vi.mock("@/lib/portal-ui", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/portal-ui")>()),
  usePortalCtx: () => state.ctx,
  usePortalTimezone: () => "America/Detroit",
}));
// Cards outside #1347 run their own queries; they are not under test here.
const others = vi.hoisted(() => () => ({
  AgreementsCard: () => null,
  PortalStayTimeline: () => null,
  PortalStayRequest: () => null,
  PushToggle: () => null,
}));
vi.mock("@/components/portal/AgreementsCard", others);
vi.mock("@/components/portal/Stays", others);
vi.mock("@/components/PushToggle", others);
vi.mock("@tanstack/react-query", async (importActual) => ({
  ...(await importActual<typeof import("@tanstack/react-query")>()),
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => {
    const name = queryKey.filter((k) => k !== "portal" && k !== "t").join(",");
    return state.queries[name] ?? q();
  },
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => mut(),
}));

// The line Brendan approved, exactly: PortalLoadFailed's two sentences.
const LINE_1 = "This is on our side. Nothing about your service has changed.";
const LINE_2 = "Try again in a minute, or reply to any of our texts or emails.";

function baseCtx() {
  return {
    token: "t",
    slug: "s",
    verified: true,
    clientQ: q({ data: { account_type: "residential", pet_waste: true } }),
    visitsQ: q({ data: [] }),
    historyQ: q({ data: [] }),
    invoicesQ: q({ data: { invoices: [], openCount: 0, openTotalCents: 0 } }),
    subsQ: q({ data: [] }),
    dogsQ: q({ data: [] }),
    stationsQ: q({ data: [] }),
    catalogQ: q({ data: [] }),
    clientAddonsQ: q({ data: [] }),
    requestsQ: q({ data: [] }),
    referralQ: q({ data: { referral_code: "ABC" } }),
    contextQ: q({ data: {} }),
    signPhotosFn: vi.fn(),
    concernMut: mut(),
    skipMut: mut(),
    rescheduleMut: mut(),
    withdrawChangeMut: mut(),
    freqMut: mut(),
    vacationMut: mut(),
    recleanMut: mut(),
    setAutopayMut: mut(),
    removeCardMut: mut(),
    paySavedMut: mut(),
    promoMut: mut(),
    subscribeAddonMut: mut(),
    cancelAddonMut: mut(),
  };
}

import { GroomReportsSection } from "@/components/portal/GroomReports";
import { Route as home } from "@/routes/portal.$slug.$token.index";
import { Route as visits } from "@/routes/portal.$slug.$token.visits";
import { Route as property } from "@/routes/portal.$slug.$token.property";
import { Route as requests } from "@/routes/portal.$slug.$token.requests";
import { Route as account } from "@/routes/portal.$slug.$token.account";

const page = (route: { options: unknown }, ctx: Record<string, unknown> = {}) => {
  state.ctx = { ...baseCtx(), ...ctx };
  return renderToStaticMarkup(
    createElement((route.options as { component: () => null }).component),
  );
};
// Visits' history list reads the portal timezone through a provider this test
// does not mount, and it is not under test, so on Visits its read has failed
// too: every count there is one more than the card's own.
const visitsPage = () => page(visits, { historyQ: failed() });
const count = (html: string, s: string) => html.split(s).length - 1;

/** The full approved line and its Retry, `n` times. */
function expectFailed(html: string, n = 1) {
  expect(count(html, LINE_1)).toBe(n);
  expect(count(html, LINE_2)).toBeGreaterThanOrEqual(n);
  expect(count(html, ">Retry</button>")).toBe(n);
  expect(html).not.toContain("does not exist");
}

beforeEach(() => {
  state.queries = {};
  state.ctx = baseCtx();
});

describe("a failed optional card says so, with Retry", () => {
  it("groom reports", () => {
    state.queries["groom-reports"] = failed();
    const html = renderToStaticMarkup(createElement(GroomReportsSection));
    expect(html).toContain("Groom reports");
    expectFailed(html);
  });

  it("walk reports, on Visits", () => {
    state.queries["walks"] = failed();
    const html = visitsPage();
    expect(html).toContain("Walk reports");
    expectFailed(html, 2);
  });

  it("how we get in, on Property", () => {
    state.queries["access"] = failed();
    const html = page(property);
    expect(html).toContain("How we get in");
    expectFailed(html);
  });

  it("book an extra visit, on Requests", () => {
    state.queries["one-off-options"] = failed();
    const html = page(requests);
    expect(html).toContain("Book an extra visit");
    expectFailed(html);
  });

  it("training, on Home and on Visits", () => {
    state.queries["training"] = failed();
    const onHome = page(home);
    expect(onHome).toContain("Training");
    expectFailed(onHome);
    const onVisits = visitsPage();
    expect(onVisits).toContain("Training");
    expectFailed(onVisits, 2);
  });

  it("vacation hold and frequency change, on Account", () => {
    state.queries["portal-selfserve"] = failed();
    expectFailed(page(account));
  });

  it("your properties, on Property", () => {
    state.queries["portal-properties"] = failed();
    const html = page(property);
    expect(html).toContain("Your properties");
    expectFailed(html);
  });

  it("the add-on catalog is not 'No add-ons available yet'", () => {
    const html = page(property, { catalogQ: failed() });
    expect(html).not.toContain("No add-ons available yet");
    expectFailed(html);
  });

  it("Retry reads Retrying… while that read is fetching", () => {
    state.queries["training"] = q({ isError: true, isFetching: true, error: new Error("x") });
    expect(page(home)).toContain("Retrying…");
  });
});

describe("a card that loaded keeps today's behavior", () => {
  it("no grooms draws nothing", () => {
    state.queries["groom-reports"] = q({ data: { reports: [], next: null } });
    expect(renderToStaticMarkup(createElement(GroomReportsSection))).toBe("");
  });

  it("no walks: no walk reports section", () => {
    state.queries["walks"] = q({ data: { reports: [], upcomingWindows: {} } });
    const html = visitsPage();
    expect(html).not.toContain("Walk reports");
    expect(count(html, LINE_1)).toBe(1); // the history read, not walks
  });

  it("no walk plan, one address, add-ons not offered: the Property tab as before", () => {
    state.queries["access"] = q({ data: { properties: [] } });
    state.queries["portal-properties"] = q({
      data: { properties: [{ id: "p1", street: "1 Main" }] },
    });
    const html = page(property);
    expect(html).not.toContain("How we get in");
    expect(html).not.toContain("Your properties");
    expect(html).toContain("No add-ons available yet");
    expect(html).not.toContain(LINE_1);
  });

  it("no properties to book for: no booking form and no failure", () => {
    state.queries["one-off-options"] = q({ data: { properties: [], days: [], services: [] } });
    expect(page(requests)).not.toContain(LINE_1);
  });

  it("training not offered: no training card", () => {
    state.queries["training"] = q({ data: { visible: false, packages: [] } });
    const html = page(home);
    expect(html).not.toContain("Open training");
    expect(html).not.toContain(LINE_1);
  });

  it("self-serve not offered: no vacation hold or frequency change", () => {
    state.queries["portal-selfserve"] = q({
      data: { allowVacationHold: false, allowFrequencyChange: false },
    });
    const html = page(account);
    expect(html).not.toContain("Vacation hold");
    expect(html).not.toContain("Service frequency");
    expect(html).not.toContain(LINE_1);
  });
});
