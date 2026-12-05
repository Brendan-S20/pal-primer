// #1188: "A property has no boundary drawn…" is about pet waste pricing and
// timing. It must not show for a client with no pet waste plan on that property.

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
vi.mock("@/lib/messages.functions", () => ({ listClientMessages: vi.fn() }));

import { SummaryTab } from "@/components/client-detail/SummaryTab";

const plan = (id: string, line: string | null, property_id = "p-1") => ({
  id,
  status: "active",
  frequency: "weekly",
  price_cents: 2500,
  property_id,
  started_on: "2026-11-01",
  ends_on: null,
  stay_id: null,
  account_type: "residential",
  dog_count: 1,
  services: line ? { name: line, service_line: line } : null,
});

const MSG = "has no boundary drawn";

function render(
  subs: unknown[],
  properties = [{ id: "p-1", street: "12 Elm St", boundary: null }],
) {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <SummaryTab
        client={{ id: "c-1", name: "QA" }}
        clientId="c-1"
        properties={properties}
        subscriptions={subs as never[]}
        visits={[]}
        dogs={[]}
        canBill={false}
        onGoToTab={() => undefined}
      />
    </QueryClientProvider>,
  );
}

describe("the no-boundary alert on the Summary tab (#1188)", () => {
  it("is not raised for a groom-only client", () => {
    expect(render([plan("a", "grooming")])).not.toContain(MSG);
  });
  it("is not raised for a walk-only client", () => {
    expect(render([plan("a", "dog_walking")])).not.toContain(MSG);
  });
  it("is not raised for a client with no active plan", () => {
    expect(render([])).not.toContain(MSG);
  });
  it("is raised for a pet waste client", () => {
    expect(render([plan("a", "pet_waste")])).toContain(MSG);
  });
  it("is raised for a mixed groom + pet waste client", () => {
    expect(render([plan("a", "grooming"), plan("b", "pet_waste")])).toContain(MSG);
  });
  it("is raised for a legacy plan with no service row", () => {
    expect(render([plan("a", null)])).toContain(MSG);
  });
  it("looks at the property the pet waste plan is on", () => {
    const props = [
      { id: "p-1", street: "12 Elm St", boundary: null },
      { id: "p-2", street: "9 Oak St", boundary: {} },
    ];
    // pet waste is on the drawn property; the undrawn one only has a groom
    expect(
      render([plan("a", "grooming", "p-1"), plan("b", "pet_waste", "p-2")], props),
    ).not.toContain(MSG);
    expect(render([plan("a", "pet_waste", "p-1")], props)).toContain(MSG);
  });
});
