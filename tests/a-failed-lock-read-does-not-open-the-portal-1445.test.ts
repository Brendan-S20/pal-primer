/* eslint-disable @typescript-eslint/no-explicit-any */
// A failed account-lock read must not open a locked business's portal (#1445).
// businessLocked swallowed the error and answered "not locked". It now throws
// the portal's fallback sentence. A locked business still answers as an
// unknown link, and an unlocked one still signs in.

import { beforeEach, describe, expect, it, vi } from "vitest";

const DB_ERROR = { message: "canceling statement due to statement timeout" };
const h = vi.hoisted(() => ({ lock: "error" as "error" | "unlocked" | "locked" }));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from() {
      let cols = "";
      const q: any = {
        select: (c: string) => ((cols = c), q),
        eq: () => q,
        maybeSingle: async () => {
          if (cols.startsWith("plan_status")) {
            if (h.lock === "error") return { data: null, error: DB_ERROR };
            return {
              data:
                h.lock === "locked"
                  ? {
                      plan_status: "trial",
                      billing_status: null,
                      trial_ends_at: "2020-01-01T00:00:00Z",
                      created_at: "2026-12-01T00:00:00Z",
                    }
                  : { is_comped: true },
              error: null,
            };
          }
          return {
            data: {
              id: "org-1",
              name: "Acme",
              portal_slug: "acme",
              logo_url: null,
              brand_color: null,
              timezone: null,
            },
            error: null,
          };
        },
      };
      return q;
    },
  },
}));

import { PORTAL_FALLBACK_MESSAGE } from "@/lib/portal-error";
import { orgBrandingBySlug } from "@/lib/portal-auth.server";

beforeEach(() => {
  h.lock = "unlocked";
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("businessLocked", () => {
  it("a failed lock read throws the fallback instead of opening the portal", async () => {
    h.lock = "error";
    await expect(orgBrandingBySlug("acme")).rejects.toThrow(PORTAL_FALLBACK_MESSAGE);
  });
  it("keeps the database's words out of the error", async () => {
    h.lock = "error";
    await expect(orgBrandingBySlug("acme")).rejects.not.toThrow(/statement timeout/);
  });
  it("a locked business still answers as an unknown link", async () => {
    h.lock = "locked";
    expect(await orgBrandingBySlug("acme")).toBeNull();
  });
  it("an unlocked business still gets its sign-in", async () => {
    expect(await orgBrandingBySlug("acme")).toMatchObject({ organizationId: "org-1" });
  });
});
