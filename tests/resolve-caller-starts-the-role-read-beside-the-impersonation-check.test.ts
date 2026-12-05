// #1174 item 5 (/invoices loaded slowly): resolveCaller waited for the
// impersonation check to finish before it started the role read. They do not
// depend on each other, so the read now starts alongside the check. What the
// caller gets does not change: the check is still awaited first, so an expired
// impersonation wins over anything the read says, and a failed read never
// becomes access.
import { beforeEach, describe, expect, it, vi } from "vitest";

const gate = vi.hoisted(() => ({ assertImpersonationSessionActive: vi.fn() }));
vi.mock("@/lib/impersonation-session.server", () => gate);

import { ACCESS_TURNED_OFF, resolveCaller } from "@/lib/authz.server";

type Row = { organization_id?: unknown; role?: unknown } | null;
type Opts = {
  role?: Row;
  roleError?: string;
  off?: Array<{ organization_id: string }>;
  overrides?: Array<{ permission: string; allowed: boolean }>;
  overridesError?: string;
};

function client(o: Opts, log: string[] = []) {
  const from = (table: string) => {
    if (table === "user_roles") {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => {
              log.push("role-read");
              return o.roleError
                ? { data: null, error: { message: o.roleError } }
                : { data: o.role ?? null, error: null };
            },
          }),
        }),
      };
    }
    const q: Record<string, unknown> = {
      eq: () => q,
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
        log.push("overrides-read");
        return Promise.resolve(
          o.overridesError
            ? { data: null, error: { message: o.overridesError } }
            : { data: o.overrides ?? [], error: null },
        ).then(res, rej);
      },
    };
    return { select: () => q };
  };
  const rpc = async () => ({ data: o.off ?? [], error: null });
  return { from, rpc };
}

beforeEach(() => {
  gate.assertImpersonationSessionActive.mockReset().mockResolvedValue(undefined);
});

describe("the role read starts without waiting for the impersonation check", () => {
  it("has begun the read while the check is still pending", async () => {
    const log: string[] = [];
    let release!: () => void;
    gate.assertImpersonationSessionActive.mockImplementation(
      () =>
        new Promise<void>((r) => {
          log.push("gate-start");
          release = () => {
            log.push("gate-done");
            r();
          };
        }),
    );
    const p = resolveCaller(client({ role: { organization_id: "o1", role: "owner" } }, log), "u1");
    await vi.waitFor(() => expect(log).toContain("gate-start"));
    await new Promise((r) => setTimeout(r, 10));
    expect(log).toContain("role-read"); // main: not yet, it waits for the gate
    expect(log).not.toContain("gate-done");
    release();
    expect(await p).toEqual({ orgId: "o1", role: "owner" });
  });
});

describe("every outcome is the one main gives", () => {
  it("owner: whole answer, no overrides read", async () => {
    const log: string[] = [];
    const c = client({ role: { organization_id: "o1", role: "owner" } }, log);
    expect(await resolveCaller(c, "u1")).toEqual({ orgId: "o1", role: "owner" });
    expect(log).not.toContain("overrides-read");
  });

  it("technician with no overrides: the two-field answer", async () => {
    const c = client({ role: { organization_id: "o1", role: "technician" } });
    expect(await resolveCaller(c, "u1")).toEqual({ orgId: "o1", role: "technician" });
  });

  it("an override grant and an override deny come through", async () => {
    const c = client({
      role: { organization_id: "o1", role: "technician" },
      overrides: [
        { permission: "view_financials", allowed: true },
        { permission: "manage_schedule", allowed: false },
      ],
    });
    const r = await resolveCaller(c, "u1");
    expect(r.overrides).toMatchObject({ view_financials: true, manage_schedule: false });
  });

  it("an expired impersonation throws first, even when the role read also fails", async () => {
    gate.assertImpersonationSessionActive.mockRejectedValue(new Error("IMPERSONATION_EXPIRED"));
    const c = client({ roleError: "db down" });
    await expect(resolveCaller(c, "u1")).rejects.toThrow("IMPERSONATION_EXPIRED");
  });

  it("an expired impersonation throws and the caller gets nothing", async () => {
    gate.assertImpersonationSessionActive.mockRejectedValue(new Error("IMPERSONATION_EXPIRED"));
    const c = client({ role: { organization_id: "o1", role: "owner" } });
    await expect(resolveCaller(c, "u1")).rejects.toThrow("IMPERSONATION_EXPIRED");
  });

  it("a failed role read throws its message", async () => {
    await expect(resolveCaller(client({ roleError: "db down" }), "u1")).rejects.toThrow("db down");
  });

  it("a failed overrides read throws, never the defaults", async () => {
    const c = client({
      role: { organization_id: "o1", role: "technician" },
      overridesError: "overrides down",
    });
    await expect(resolveCaller(c, "u1")).rejects.toThrow("overrides down");
  });

  it("no row, or a turned-off person, is refused as before", async () => {
    await expect(resolveCaller(client({ role: null }), "u1")).rejects.toThrow(
      "No organization for user",
    );
    const off = client({
      role: { organization_id: "o1", role: "owner" },
      off: [{ organization_id: "o1" }],
    });
    await expect(resolveCaller(off, "u1")).rejects.toThrow(ACCESS_TURNED_OFF);
  });
});
