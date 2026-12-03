// #900: within one getShellParts request the features, the billing and trial
// banners and the clock each read the organizations row with their own column
// list, and the profile and the clock both read the person's staff row. When
// the request shares lookups that is one read of each. Anywhere else, and
// whenever the combined read does not work, every part reads as it always did.

import { describe, expect, it, vi } from "vitest";
import { shareCallerLookups } from "@/lib/caller-lookup.server";
import { sharedOrgRow } from "@/lib/org-shared-row.server";
import { readOrgBillingRow } from "@/lib/billing-state.server";
import { readMyStaffRow } from "@/lib/profile.functions";

const ROW = {
  id: "org-1",
  name: "Paws",
  active_client_count: 5000,
  billing_status: "active",
  plan_status: "active",
  plan_id: "p1",
  stripe_customer_id: "cus",
  stripe_subscription_id: "sub",
  current_period_end: null,
  suspended_at: null,
  grace_expires_at: null,
  trial_ends_at: null,
  created_at: "2026-01-01",
  timezone: "America/Detroit",
  service_lines: ["pet_waste"],
  commercial_accounts: false,
  require_completion_photo: true,
  reclean_window_hours: 24,
  visit_checklist: [],
  email_visit_checklist: false,
};

function orgClient(answer: { data: unknown; error: { message: string } | null }) {
  const maybeSingle = vi.fn(async () => answer);
  const single = vi.fn(async () => ({ data: { id: "org-1", plain: true }, error: null }));
  const eq = vi.fn(() => ({ maybeSingle, single }));
  const select = vi.fn((_columns: string) => ({ eq }));
  const from = vi.fn(() => ({ select }));
  return { db: { from }, select, maybeSingle, single };
}

describe("the business's row, read once for the shell", () => {
  it("is one request for features, billing and the clock together", async () => {
    const { db, select } = orgClient({ data: ROW, error: null });
    shareCallerLookups(db);
    const [a, b, c, billing] = await Promise.all([
      sharedOrgRow(db, "org-1"),
      sharedOrgRow(db, "org-1"),
      sharedOrgRow(db, "org-1"),
      readOrgBillingRow(db, "org-1"),
    ]);
    expect(select).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(billing.error).toBeNull();
    // The billing row carries the billing columns and nothing else.
    expect(Object.keys(billing.data as object).sort()).toEqual(
      [
        "id",
        "name",
        "active_client_count",
        "billing_status",
        "plan_status",
        "plan_id",
        "stripe_customer_id",
        "stripe_subscription_id",
        "current_period_end",
        "suspended_at",
        "grace_expires_at",
        "trial_ends_at",
        "created_at",
      ].sort(),
    );
    expect((billing.data as any).active_client_count).toBe(5000);
  });

  it("asks for every column the parts read, in one select", async () => {
    const { db, select } = orgClient({ data: ROW, error: null });
    shareCallerLookups(db);
    await sharedOrgRow(db, "org-1");
    const columns = (select.mock.calls[0]?.[0] ?? "").split(", ");
    for (const col of Object.keys(ROW)) expect(columns).toContain(col);
    expect(columns).toHaveLength(Object.keys(ROW).length);
  });

  it("answers null, so every part reads for itself, when the read fails", async () => {
    const { db, single } = orgClient({ data: null, error: { message: "no such column" } });
    shareCallerLookups(db);
    expect(await sharedOrgRow(db, "org-1")).toBeNull();
    // The billing row falls back to its own read.
    const billing = await readOrgBillingRow(db, "org-1");
    expect(single).toHaveBeenCalledTimes(1);
    expect(billing.data).toEqual({ id: "org-1", plain: true });
  });

  it("answers null when there is no such row", async () => {
    const { db } = orgClient({ data: null, error: null });
    shareCallerLookups(db);
    expect(await sharedOrgRow(db, "org-1")).toBeNull();
  });

  it("is not shared for a client nobody registered", async () => {
    const { db, select } = orgClient({ data: ROW, error: null });
    expect(await sharedOrgRow(db, "org-1")).toBeNull();
    expect(select).not.toHaveBeenCalled();
  });
});

describe("the person's staff row, read once for the profile and the clock", () => {
  function staffClient() {
    const maybeSingle = vi.fn(async () => ({ data: { id: "s1", active: true }, error: null }));
    const eq = vi.fn(() => ({ maybeSingle }));
    const select = vi.fn(() => ({ eq }));
    return { db: { from: vi.fn(() => ({ select })) }, maybeSingle };
  }

  it("is one read when the request shares lookups", async () => {
    const { db, maybeSingle } = staffClient();
    shareCallerLookups(db);
    await Promise.all([readMyStaffRow(db, "u1"), readMyStaffRow(db, "u1")]);
    expect(maybeSingle).toHaveBeenCalledTimes(1);
  });

  it("reads each time otherwise", async () => {
    const { db, maybeSingle } = staffClient();
    await readMyStaffRow(db, "u1");
    await readMyStaffRow(db, "u1");
    expect(maybeSingle).toHaveBeenCalledTimes(2);
  });
});
