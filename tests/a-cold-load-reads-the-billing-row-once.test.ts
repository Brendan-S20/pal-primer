// #900: the shell asked for the business's organizations row twice on a cold
// load, once for the trial banner and once for the billing banner, with the
// same columns. Within a request that shares caller lookups it is one read;
// anywhere else it is a read each, as before.

import { describe, expect, it, vi } from "vitest";
import { readOrgBillingRow } from "@/lib/billing-state.server";
import { shareCallerLookups } from "@/lib/caller-lookup.server";

function client(answer: { data: unknown; error: { message: string } | null }) {
  const single = vi.fn(async () => answer);
  const eq = vi.fn(() => ({ single }));
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select }));
  return { db: { from }, single };
}

describe("readOrgBillingRow", () => {
  it("reads once for a request that shares lookups", async () => {
    const { db, single } = client({ data: { id: "org-1" }, error: null });
    shareCallerLookups(db);
    const [a, b] = await Promise.all([
      readOrgBillingRow(db, "org-1"),
      readOrgBillingRow(db, "org-1"),
    ]);
    expect(single).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
  });

  it("keeps two businesses apart", async () => {
    const { db, single } = client({ data: { id: "x" }, error: null });
    shareCallerLookups(db);
    await readOrgBillingRow(db, "org-1");
    await readOrgBillingRow(db, "org-2");
    expect(single).toHaveBeenCalledTimes(2);
  });

  it("reads every time for a client nobody registered", async () => {
    const { db, single } = client({ data: { id: "org-1" }, error: null });
    await readOrgBillingRow(db, "org-1");
    await readOrgBillingRow(db, "org-1");
    expect(single).toHaveBeenCalledTimes(2);
  });

  it("hands back an error as the answer, not a throw", async () => {
    const { db } = client({ data: null, error: { message: "boom" } });
    shareCallerLookups(db);
    await expect(readOrgBillingRow(db, "org-1")).resolves.toEqual({
      data: null,
      error: { message: "boom" },
    });
  });
});
