// A portal read that fails used to fall through `data ?? []` and print the
// empty state: "No visits", "No invoices yet", "No dogs on file yet", and no
// "open invoice" card at all, to a customer whose account is fine. It now says
// the read failed (the sentences the portal's own dead-end screen already
// uses) and offers Retry. Failed saves no longer close the form or throw away
// what the customer typed, and raw server text goes through readableError.
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";

const q = (over: Record<string, unknown> = {}) => ({
  data: undefined,
  isLoading: false,
  isError: false,
  isFetching: false,
  error: null,
  refetch: vi.fn(),
  ...over,
});
const failed = () => q({ isError: true, error: new Error("relation \"visits\" does not exist") });
const mut = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false });

const state = vi.hoisted(() => ({ ctx: {} as Record<string, unknown> }));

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
// Sibling cards run their own queries; they are not under test here.
const cards = vi.hoisted(() => () => ({
  AgreementsCard: () => null,
  TrainingCard: () => null,
  PortalStayTimeline: () => null,
  PortalStayRequest: () => null,
  usePortalWalks: () => ({ reports: [], upcomingWindows: {} }),
  WalkReportsSection: () => null,
  WalkAccessCard: () => null,
  OneOffBookingCard: () => null,
  PushToggle: () => null,
}));
vi.mock("@/components/portal/AgreementsCard", cards);
vi.mock("@/components/portal/TrainingCard", cards);
vi.mock("@/components/portal/Stays", cards);
vi.mock("@/components/portal/WalkReports", cards);
vi.mock("@/components/portal/WalkAccessCard", cards);
vi.mock("@/components/portal/OneOffBookingCard", cards);
vi.mock("@/components/PushToggle", cards);
vi.mock("@tanstack/react-query", async (importActual) => ({
  ...(await importActual<typeof import("@tanstack/react-query")>()),
  useQuery: () => q(),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => mut(),
}));

const FAILED_COPY = "This is on our side. Nothing about your service has changed.";

function baseCtx(over: Record<string, unknown> = {}) {
  return {
    token: "t",
    slug: "s",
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
    ...over,
  };
}

import { Route as home } from "@/routes/portal.$slug.$token.index";
import { Route as visits } from "@/routes/portal.$slug.$token.visits";
import { Route as billing } from "@/routes/portal.$slug.$token.billing";
import { Route as property } from "@/routes/portal.$slug.$token.property";
import { Route as requests } from "@/routes/portal.$slug.$token.requests";
import { Route as account } from "@/routes/portal.$slug.$token.account";

const routes: Record<string, any> = {
  "portal.$slug.$token.index": home,
  "portal.$slug.$token.visits": visits,
  "portal.$slug.$token.billing": billing,
  "portal.$slug.$token.property": property,
  "portal.$slug.$token.requests": requests,
  "portal.$slug.$token.account": account,
};

async function render(route: string, over: Record<string, unknown>) {
  state.ctx = baseCtx(over);
  return renderToStaticMarkup(createElement(routes[route].options.component));
}

describe("a failed portal load says so", () => {
  it("Home: visits, invoices and recent service", async () => {
    const html = await render("portal.$slug.$token.index", {
      visitsQ: failed(),
      invoicesQ: failed(),
      historyQ: failed(),
    });
    expect(html).not.toContain("No visits scheduled");
    expect(html).not.toContain("No completed visits yet");
    expect(html.split(FAILED_COPY).length - 1).toBe(3);
    expect(html).toContain("Retry");
  });

  it("Home: an empty list still reads as empty when nothing failed", async () => {
    const html = await render("portal.$slug.$token.index", {});
    expect(html).toContain("No visits scheduled");
    expect(html).not.toContain(FAILED_COPY);
  });

  it("Visits: upcoming, plan and history", async () => {
    const html = await render("portal.$slug.$token.visits", {
      visitsQ: failed(),
      subsQ: failed(),
      historyQ: failed(),
    });
    expect(html).not.toContain("No visits scheduled yet");
    expect(html.split(FAILED_COPY).length - 1).toBe(3);
  });

  it("Billing: a failed invoice read is not 'No invoices yet'", async () => {
    const html = await render("portal.$slug.$token.billing", { invoicesQ: failed() });
    expect(html).not.toContain("No invoices yet");
    expect(html).toContain(FAILED_COPY);
    expect(html).not.toContain("Couldn&#x27;t load your invoices.");
    expect(html).toContain("Retry");
  });

  it("Billing: the retry button shows Retrying while that read is fetching", async () => {
    const html = await render("portal.$slug.$token.billing", {
      invoicesQ: q({ isError: true, isFetching: true, error: new Error("x") }),
    });
    expect(html).toContain("Retrying…");
  });

  it("Property: a failed dogs read is not 'No dogs on file yet'", async () => {
    const html = await render("portal.$slug.$token.property", { dogsQ: failed() });
    expect(html).not.toContain("No dogs on file yet");
    expect(html).toContain(FAILED_COPY);
  });

  it("Requests: a failed read is not an empty list", async () => {
    const html = await render("portal.$slug.$token.requests", { requestsQ: failed() });
    expect(html).toContain(FAILED_COPY);
  });

  it("Account: a failed referral read is not 'No referral code yet'", async () => {
    const html = await render("portal.$slug.$token.account", { referralQ: failed() });
    expect(html).not.toContain("No referral code yet");
    expect(html).toContain(FAILED_COPY);
  });

  it("never prints the server's own text", async () => {
    const html = await render("portal.$slug.$token.index", { visitsQ: failed() });
    expect(html).not.toContain("does not exist");
  });
});

describe("a failed save is not a finished one", () => {
  const ui = readFileSync("src/lib/portal-ui.tsx", "utf8");

  it("toasts go through readableError, not e.message", () => {
    const files = [
      "src/lib/portal-ui.tsx",
      "src/routes/portal.$slug.$token.billing.tsx",
      "src/routes/portal.$slug.$token.account.tsx",
      "src/routes/portal.$slug.$token.grooming.tsx",
      "src/routes/portal.$slug.$token.training.tsx",
      "src/components/portal/Stays.tsx",
      "src/components/portal/AgreementsCard.tsx",
      "src/components/portal/OneOffBookingCard.tsx",
      "src/components/portal/WalkAccessCard.tsx",
      "src/components/portal/PortalVaccines.tsx",
    ];
    for (const f of files) {
      expect(readFileSync(f, "utf8"), f).not.toMatch(/toast\.error\((\(?\w+ as Error\)?|e|err)\.message\)/);
    }
    expect(readFileSync("src/routes/portal.$slug.$token.pay.$invoiceId.tsx", "utf8")).toContain(
      'readableError(intentQ.error, "Could not start payment.")',
    );
  });

  it("the concern, promo, skip and reschedule forms wait for the server before they close", () => {
    expect(ui).not.toMatch(/onSubmit\(cat, msg\);\s*setOpen\(false\)/);
    expect(ui).not.toMatch(/onSubmit\(cat, msg\);\s*setMsg\(""\)/);
    expect(ui).not.toMatch(/onSubmit\(code\.trim\(\)\);\s*setCode\(""\)/);
    expect(ui).not.toMatch(/onSkip\(reason, [^)]*\);\s*setSkipOpen\(false\)/);
    expect(ui).not.toMatch(/onReschedule\(newDate, [^)]*\);\s*setReschedOpen\(false\)/);
    expect(ui).toMatch(/await onSubmit\(cat, msg\)/);
    expect(ui).toMatch(/await onSubmit\(code\.trim\(\)\)/);
  });

  it("the pages hand those forms a promise", () => {
    const v = readFileSync("src/routes/portal.$slug.$token.visits.tsx", "utf8");
    expect(v).toContain("skipMut.mutateAsync");
    expect(v).toContain("rescheduleMut.mutateAsync");
    expect(v).toContain("concernMut.mutateAsync");
    expect(readFileSync("src/routes/portal.$slug.$token.requests.tsx", "utf8")).toContain(
      "concernMut.mutateAsync",
    );
    expect(readFileSync("src/routes/portal.$slug.$token.billing.tsx", "utf8")).toContain(
      "promoMut.mutateAsync",
    );
  });

  it("the sign-in entry says the lookup failed instead of 'Company not found'", () => {
    expect(ui).toMatch(/if \(orgQ\.isError\)/);
  });
});
