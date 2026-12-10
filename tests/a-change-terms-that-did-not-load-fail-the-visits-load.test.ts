// #1349: loadChangeTerms logged a failed portal_visit_change_terms read and
// returned the rows without terms, so the portal drew skip/reschedule as open
// and free. A failed read now fails the visits load (the existing failed-load
// path); a good read still returns the terms.
import { beforeEach, describe, expect, it, vi } from "vitest";
const fixtures = vi.hoisted(() => ({ termsError: null as string | null }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (d: any) => d;
    const b: any = {
      inputValidator: (v: any) => ((validate = v), b),
      handler: (h: any) => async (opts: any) => h({ data: validate(opts.data) }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (name: string) => {
      if (name === "portal_list_upcoming_visits")
        return {
          data: [{ visit_id: "v1", scheduled_on: "2030-01-01", eta_start: null, eta_end: null }],
          error: null,
        };
      if (name === "portal_visit_change_terms")
        return fixtures.termsError
          ? { data: null, error: { message: fixtures.termsError } }
          : { data: [], error: null };
      return { data: null, error: null };
    },
    from: () => {
      const q: any = {
        select: () => q,
        in: () => q,
        eq: () => q,
        not: () => q,
        maybeSingle: async () => ({ data: null, error: null }),
        then: (r: any, j: any) => Promise.resolve({ data: [], error: null }).then(r, j),
      };
      return q;
    },
  },
}));
vi.mock("@/lib/portal-auth.server", () => ({
  requirePortalSession: vi.fn(async () => ({
    clientId: "client-a",
    organizationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    preview: false,
  })),
}));
import { portalListUpcomingVisits } from "@/lib/portal.functions";
const token = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const call = () => (portalListUpcomingVisits as any)({ data: { token } });

beforeEach(() => {
  fixtures.termsError = null;
});

describe("portal visits and their change terms (#1349)", () => {
  it("fails the load when the change terms cannot be read", async () => {
    fixtures.termsError = "permission denied";
    vi.spyOn(console, "error").mockImplementation(() => {});
    const err = await call().catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    // Still a failure, but the customer reads the approved sentence (#1348).
    expect((err as Error).message).toBe(
      "We couldn't finish that. Try again in a minute, or reply to any of our texts or emails.",
    );
    expect((err as Error).message).not.toContain("permission denied");
  });
  it("returns the visits when the terms read", async () => {
    const rows = await call();
    expect(rows).toHaveLength(1);
    expect(rows[0].visit_id).toBe("v1");
  });
});
