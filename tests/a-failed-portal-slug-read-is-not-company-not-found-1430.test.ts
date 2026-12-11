// /portal/:slug: a failed organizations read is not "Company not found" (#1430).
// The server dropped the read's error, so an outage looked like a missing
// company. It now throws, and the page shows its existing failed-load card.

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  fail: null as null | "portal_slug" | "slug",
  orgs: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/integrations/supabase/client.server", () => {
  const from = () => {
    let col = "";
    let val = "";
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a chainable query stub
    const q: any = {
      select: () => q,
      eq: (c: string, v: string) => ((col = c), (val = v), q),
      maybeSingle: () =>
        Promise.resolve(
          h.fail === col
            ? { data: null, error: { message: "canceling statement due to statement timeout" } }
            : { data: h.orgs.find((o) => o[col] === val) ?? null, error: null },
        ),
    };
    return q;
  };
  return { supabaseAdmin: { from } };
});
vi.mock("@/lib/account-lock.server", () => ({
  lockForOrg: async () => ({ locked: false }),
  lockForOrgOrThrow: async () => ({ locked: false }),
}));

import { orgBrandingBySlug } from "@/lib/portal-auth.server";

const ORG = { id: "org-1", name: "Acme", slug: "acme", portal_slug: "acme-portal" };

beforeEach(() => {
  h.fail = null;
  h.orgs = [ORG];
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the portal sign-in by slug", () => {
  it("throws when the portal-address read fails", async () => {
    h.fail = "portal_slug";
    await expect(orgBrandingBySlug("acme-portal")).rejects.toThrow();
  });

  it("throws when the booking-link read fails", async () => {
    h.fail = "slug";
    await expect(orgBrandingBySlug("nobody-here")).rejects.toThrow();
  });

  it("keeps the database's words out of the error", async () => {
    h.fail = "portal_slug";
    await expect(orgBrandingBySlug("acme-portal")).rejects.not.toThrow(/statement timeout/);
  });

  it("still answers null for a slug nobody has, and finds a real one", async () => {
    expect(await orgBrandingBySlug("nobody-here")).toBeNull();
    expect((await orgBrandingBySlug("acme-portal"))?.organizationId).toBe("org-1");
  });
});
