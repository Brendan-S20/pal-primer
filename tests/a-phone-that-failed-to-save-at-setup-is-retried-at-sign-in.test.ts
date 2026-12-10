// #1305: the phone save failed during setup, the owner role existed, and every
// later sign-in returned at the "existing role" branch without trying again.
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  role: { role: "owner", organization_id: "org1" } as any,
  org: { contact_phone: null, created_at: new Date().toISOString() } as any,
  bootstrap: vi.fn(),
}));

vi.mock("@/lib/mfa", () => ({ needsSecondStep: async () => false }));
vi.mock("@/lib/org.functions", () => ({ bootstrapOrganization: state.bootstrap }));
vi.mock("@/integrations/supabase/client", () => {
  // A chainable read: every filter returns the same builder; maybeSingle answers.
  const q = (table: string) => {
    const b: any = {
      select: () => b,
      eq: () => b,
      order: () => b,
      limit: () => b,
      maybeSingle: async () => ({
        data:
          table === "user_roles"
            ? (b.__first ? state.firstOwner : state.role)
            : state.org,
      }),
    };
    return b;
  };
  return {
    supabase: {
      from: (table: string) => {
        const b = q(table);
        // The sign-in's own role read has no ordering; the creator read orders.
        const order = b.order;
        b.order = (...a: unknown[]) => {
          b.__first = true;
          return order(...a);
        };
        return b;
      },
    },
  };
});

import { ensureBootstrapped } from "@/lib/ensure-workspace";

const user = (md: Record<string, unknown> = { phone: "313-555-0100" }) => ({
  id: "u1",
  email: "o@example.com",
  user_metadata: md,
});

beforeEach(() => {
  state.bootstrap.mockReset().mockResolvedValue({ organizationId: "org1" });
  state.role = { role: "owner", organization_id: "org1" };
  state.org = { contact_phone: null, created_at: new Date().toISOString() };
  state.firstOwner = { user_id: "u1" };
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("a signup phone that never saved is retried on the next sign-in", () => {
  it("retries with the number kept in metadata", async () => {
    expect(await ensureBootstrapped(user())).toBe(false);
    expect(state.bootstrap).toHaveBeenCalledTimes(1);
    expect(state.bootstrap.mock.calls[0][0].data.phone).toBe("313-555-0100");
  });

  it("does nothing when the phone is already saved", async () => {
    state.org.contact_phone = "313-555-0100";
    await ensureBootstrapped(user());
    expect(state.bootstrap).not.toHaveBeenCalled();
  });

  it("does nothing when metadata holds no number, or for a non-owner", async () => {
    await ensureBootstrapped(user({}));
    state.role.role = "technician";
    await ensureBootstrapped(user());
    expect(state.bootstrap).not.toHaveBeenCalled();
  });

  it("leaves an old business alone: an empty phone there is the owner's choice", async () => {
    state.org.created_at = new Date(Date.now() - 30 * 86400000).toISOString();
    await ensureBootstrapped(user());
    expect(state.bootstrap).not.toHaveBeenCalled();
  });

  it("a second owner added to a young business does not get their own phone written on it", async () => {
    state.firstOwner = { user_id: "someone-else" };
    await ensureBootstrapped(user());
    expect(state.bootstrap).not.toHaveBeenCalled();
  });

  it("does nothing when the first owner cannot be read", async () => {
    state.firstOwner = null;
    await ensureBootstrapped(user());
    expect(state.bootstrap).not.toHaveBeenCalled();
  });

  it("a failed retry shows nothing: it is logged and sign-in carries on", async () => {
    state.bootstrap.mockRejectedValue(new Error("Your contact details were not saved: boom"));
    await expect(ensureBootstrapped(user())).resolves.toBe(false);
    expect(console.error).toHaveBeenCalled();
  });
});
