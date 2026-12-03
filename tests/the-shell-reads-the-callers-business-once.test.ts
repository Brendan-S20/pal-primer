// #900: getShellContext asks for the business (getMyOrg) and the account lock
// together. Both start from the caller's own user_roles row, and the lock
// used to read that row again. Now getMyOrg hands the business id it just read
// to the lock, in the same request. The lock is still computed for the
// caller's own business on every request, a caller with no readable row, or a
// failed read, falls back to the old separate read, and nothing is kept
// between requests.

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthedContext } from "@/lib/server-fn-context";

const mocks = vi.hoisted(() => ({
  lockForUser: vi.fn(),
  lockForOrg: vi.fn(),
  resolveCaller: vi.fn(),
  accessTurnedOff: vi.fn(),
  readRoleOverrides: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({
  createServerOnlyFn: (fn: unknown) => fn,
  createServerFn: () => {
    const builder = {
      middleware: () => builder,
      handler: (fn: unknown) => fn,
      inputValidator: () => builder,
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/account-lock.server", () => ({
  lockForUser: mocks.lockForUser,
  lockForOrg: mocks.lockForOrg,
}));
vi.mock("@/lib/authz.server", () => ({
  resolveCaller: mocks.resolveCaller,
  accessTurnedOff: mocks.accessTurnedOff,
}));
vi.mock("@/lib/role-permissions.server", () => ({ readRoleOverrides: mocks.readRoleOverrides }));

const OPEN = { locked: false };
const LOCKED = { locked: true };

function ctx(userId: string, roleRow: { data: unknown; error: { message: string } | null }) {
  const maybeSingle = vi.fn(async () => roleRow);
  const single = vi.fn(async () => ({
    data: { id: "org-mine", name: "Paws", country: "US" },
    error: null,
  }));
  const eq = vi.fn(() => ({ maybeSingle, single }));
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select }));
  return { supabase: { from }, userId, claims: undefined } as unknown as AuthedContext;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.lockForUser.mockResolvedValue({ orgId: "org-from-admin-read", lock: OPEN });
  mocks.lockForOrg.mockResolvedValue(OPEN);
  mocks.resolveCaller.mockResolvedValue({ role: "owner", overrides: {} });
  mocks.accessTurnedOff.mockResolvedValue([]);
  mocks.readRoleOverrides.mockResolvedValue({});
});

describe("the account lock reuses the business id getMyOrg read", () => {
  it("does not read user_roles again when it is told the business id", async () => {
    const { loadAccountLock } = await import("@/lib/account-lock.functions");
    const answer = await loadAccountLock(
      ctx("u1", { data: null, error: null }),
      Promise.resolve("org-mine"),
    );
    expect(mocks.lockForUser).not.toHaveBeenCalled();
    expect(mocks.lockForOrg).toHaveBeenCalledTimes(1);
    expect(mocks.lockForOrg).toHaveBeenCalledWith("org-mine");
    expect(answer).toEqual({ locked: false, canChoosePlan: true });
  });

  it("still asks who the caller is, and what they may do, when the account is locked", async () => {
    mocks.lockForOrg.mockResolvedValue(LOCKED);
    mocks.resolveCaller.mockResolvedValue({ role: "dispatcher", overrides: {} });
    const { loadAccountLock } = await import("@/lib/account-lock.functions");
    const answer = await loadAccountLock(
      ctx("u2", { data: null, error: null }),
      Promise.resolve("org-mine"),
    );
    expect(mocks.resolveCaller).toHaveBeenCalledTimes(1);
    expect(mocks.resolveCaller.mock.calls[0][1]).toBe("u2");
    expect(answer).toMatchObject({ locked: true, canChoosePlan: false });
  });

  it.each([
    ["no business row", () => Promise.resolve(null)],
    ["a failed read", () => Promise.reject(new Error("db down"))],
    ["nothing handed over", () => undefined],
  ])("reads the row itself, as before, with %s", async (_name, makeHanded) => {
    const { loadAccountLock } = await import("@/lib/account-lock.functions");
    const answer = await loadAccountLock(ctx("u3", { data: null, error: null }), makeHanded());
    expect(mocks.lockForUser).toHaveBeenCalledTimes(1);
    expect(mocks.lockForUser).toHaveBeenCalledWith("u3");
    expect(mocks.lockForOrg).not.toHaveBeenCalled();
    expect(answer).toEqual({ locked: false, canChoosePlan: true });
  });
});

describe("getMyOrg says which business it found, without changing its answer", () => {
  it("tells the listener the business id of the caller's own row", async () => {
    const { loadMyOrg } = await import("@/lib/org.functions");
    const seen = vi.fn();
    const answer = await loadMyOrg(
      ctx("u1", { data: { organization_id: "org-mine", role: "owner" }, error: null }),
      seen,
    );
    expect(seen).toHaveBeenCalledWith("org-mine");
    expect(answer.organization?.role).toBe("owner");
  });

  it("tells it null when the caller belongs to no business", async () => {
    const { loadMyOrg } = await import("@/lib/org.functions");
    const seen = vi.fn();
    const answer = await loadMyOrg(ctx("u4", { data: null, error: null }), seen);
    expect(seen).toHaveBeenCalledWith(null);
    expect(answer).toEqual({ organization: null, accessTurnedOff: null });
  });

  it("still refuses a person their business turned off, and still tells the lock the id", async () => {
    mocks.accessTurnedOff.mockResolvedValue([
      { organizationId: "org-mine", organizationName: "Paws" },
    ]);
    const { loadMyOrg } = await import("@/lib/org.functions");
    const seen = vi.fn();
    const answer = await loadMyOrg(
      ctx("u5", { data: { organization_id: "org-mine", role: "technician" }, error: null }),
      seen,
    );
    expect(answer).toEqual({ organization: null, accessTurnedOff: { organizationName: "Paws" } });
    expect(seen).toHaveBeenCalledWith("org-mine");
  });

  it("is not changed by a listener that throws", async () => {
    const { loadMyOrg } = await import("@/lib/org.functions");
    const answer = await loadMyOrg(
      ctx("u6", { data: { organization_id: "org-mine", role: "owner" }, error: null }),
      () => {
        throw new Error("boom");
      },
    );
    expect(answer.organization?.role).toBe("owner");
  });

  it("never reports a business when the read failed", async () => {
    const { loadMyOrg } = await import("@/lib/org.functions");
    const seen = vi.fn();
    await expect(
      loadMyOrg(ctx("u7", { data: null, error: { message: "nope" } }), seen),
    ).rejects.toThrow("nope");
    expect(seen).not.toHaveBeenCalled();
  });
});

describe("getShellContext wires the two together, per request", () => {
  async function shellWith(role: { id: string | null; fail?: boolean }) {
    vi.resetModules();
    const org = vi.fn(async (_c: unknown, cb?: (id: string | null) => void) => {
      if (role.fail) throw new Error("role read failed");
      cb?.(role.id);
      return { organization: null, accessTurnedOff: null };
    });
    const lock = vi.fn(async (_c: unknown, _known?: Promise<string | null>) => ({
      locked: false,
      canChoosePlan: true,
    }));
    vi.doMock("@/lib/org.functions", () => ({ loadMyOrg: org }));
    vi.doMock("@/lib/account-lock.functions", () => ({ loadAccountLock: lock }));
    const { loadShellContext } = await import("@/lib/shell-context.functions");
    return { loadShellContext, org, lock };
  }

  it("gives the lock the id getMyOrg read for THIS caller", async () => {
    const a = await shellWith({ id: "org-a" });
    await a.loadShellContext(ctx("ua", { data: null, error: null }));
    await expect(a.lock.mock.calls[0][1]).resolves.toBe("org-a");
    // A different caller in a different request gets their own, nothing kept.
    const b = await shellWith({ id: "org-b" });
    await b.loadShellContext(ctx("ub", { data: null, error: null }));
    await expect(b.lock.mock.calls[0][1]).resolves.toBe("org-b");
  });

  it("gives the lock null when getMyOrg fails first, so it reads the row itself", async () => {
    const s = await shellWith({ id: null, fail: true });
    await expect(s.loadShellContext(ctx("uc", { data: null, error: null }))).rejects.toThrow(
      "role read failed",
    );
    await expect(s.lock.mock.calls[0][1]).resolves.toBeNull();
  });
});
