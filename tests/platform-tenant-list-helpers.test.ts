import { describe, expect, it } from "vitest";
import {
  chipCounts,
  latestSignIn,
  matchesChip,
  pickOwner,
  trialEndsLabel,
} from "@/lib/platform-tenant-list";

const acct = (email: string, last: string | null, name?: string) => ({
  email,
  name,
  last_sign_in_at: last,
});
const accounts = new Map([
  ["a", acct("a@x.test", "2026-12-01T10:00:00Z", "Ann")],
  ["b", acct("b@x.test", "2026-12-01T12:00:00+00:00", " ")],
  ["c", acct("c@x.test", null)],
]);

describe("latestSignIn", () => {
  it("takes the newest member sign-in by instant", () => {
    const m = [
      { user_id: "a", role: "owner" },
      { user_id: "b", role: "dispatcher" },
    ];
    expect(latestSignIn(m, accounts)).toBe("2026-12-01T12:00:00+00:00");
  });
  it("is null with no members, no sign-ins, or unreadable accounts", () => {
    expect(latestSignIn([], accounts)).toBeNull();
    expect(
      latestSignIn(
        [
          { user_id: "c", role: "owner" },
          { user_id: "zz", role: "x" },
        ],
        accounts,
      ),
    ).toBeNull();
  });
});

describe("pickOwner", () => {
  it("returns null when nobody holds the owner role", () => {
    expect(pickOwner([{ user_id: "a", role: "dispatcher" }], accounts)).toBeNull();
  });
  it("prefers the most recent sign-in among owners and trims blank names", () => {
    const m = [
      { user_id: "a", role: "owner" },
      { user_id: "b", role: "owner" },
    ];
    expect(pickOwner(m, accounts)).toEqual({ name: null, email: "b@x.test" });
  });
  it("is stable on ties and returns the name when stored", () => {
    const m = [
      { user_id: "c", role: "owner" },
      { user_id: "zz", role: "owner" },
    ];
    expect(pickOwner(m, accounts)).toEqual({ name: null, email: "c@x.test" });
    expect(pickOwner([{ user_id: "a", role: "owner" }], accounts)).toEqual({
      name: "Ann",
      email: "a@x.test",
    });
  });
  it("still returns the owner when the account could not be read", () => {
    expect(pickOwner([{ user_id: "gone", role: "owner" }], accounts)).toEqual({
      name: null,
      email: null,
    });
  });
});

describe("chips", () => {
  const rows = [
    { billing_status: "active", plan_status: "trialing", is_comped: false },
    { billing_status: "past_due", plan_status: "past_due" },
    { billing_status: "suspended", plan_status: "active", suspended_at: "2026-11-01" },
    { billing_status: "free", plan_status: "free", is_comped: true },
    { billing_status: "active", plan_status: "active" },
  ];
  it("filters each chip", () => {
    expect(rows.filter((r) => matchesChip(r, "trialing"))).toHaveLength(1);
    expect(rows.filter((r) => matchesChip(r, "past_due"))).toHaveLength(1);
    expect(rows.filter((r) => matchesChip(r, "suspended"))).toHaveLength(1);
    expect(rows.filter((r) => matchesChip(r, "comped"))).toHaveLength(1);
    expect(rows.filter((r) => matchesChip(r, "all"))).toHaveLength(5);
  });
  it("counts per chip and tolerates rows without the new fields", () => {
    expect(chipCounts(rows)).toEqual({ all: 5, trialing: 1, past_due: 1, suspended: 1, comped: 1 });
    expect(matchesChip({ billing_status: "active" }, "comped")).toBe(false);
  });
});

describe("trialEndsLabel", () => {
  const now = Date.parse("2026-12-02T00:00:00Z");
  it("says ended once past, a date while running, dash when none", () => {
    expect(trialEndsLabel("2026-12-01T00:00:00Z", now)).toBe("ended");
    expect(trialEndsLabel("2026-12-20T12:00:00Z", now)).not.toBe("ended");
    expect(trialEndsLabel("2026-12-20T12:00:00Z", now)).not.toBe("-");
    expect(trialEndsLabel(null, now)).toBe("-");
    expect(trialEndsLabel("garbage", now)).toBe("-");
  });
});
