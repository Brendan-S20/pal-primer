/** seed_demo_org itself refuses a business that is not a demo account (#1267).
 *  The rule used to live only in reseedDemoData, so an owner or office manager
 *  calling the function through the API could replace their own records.
 *
 *  Local stack only. CI builds the database from migrations before running
 *  this suite; skipped without TEST_SUPABASE_* env. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbEnabled, insertRow, makeWalkOrg, type WalkOrg } from "../support/walk-db";
import { isDemoOrganization } from "../../src/lib/demo-org";

let org: WalkOrg;
let clientId: string;

const reseed = (who: WalkOrg["owner"]) => who.client.rpc("seed_demo_org", { _org_id: org.orgId });

async function business() {
  const r = await org.admin
    .from("organizations")
    .select("slug, is_comped, brand_color, contact_phone, contact_email")
    .eq("id", org.orgId)
    .single();
  if (r.error) throw new Error(r.error.message);
  return r.data;
}

async function clientIds() {
  const r = await org.admin.from("clients").select("id").eq("organization_id", org.orgId);
  if (r.error) throw new Error(r.error.message);
  return (r.data ?? []).map((c) => c.id as string);
}

async function setComped(is_comped: boolean) {
  const r = await org.admin.from("organizations").update({ is_comped }).eq("id", org.orgId);
  expect(r.error).toBeNull();
}

describe.skipIf(!dbEnabled)("seed_demo_org is for demo accounts only", () => {
  beforeAll(async () => {
    org = await makeWalkOrg("Demo only");
    // The seed refuses a business with nobody who runs routes. Without this a
    // refusal below could be that one.
    const tech = await org.admin.from("staff").upsert(
      {
        organization_id: org.orgId,
        user_id: org.owner.userId,
        role: "owner",
        display_name: "Owner",
        active: true,
        is_field_tech: true,
        is_field_tech_overridden: true,
      },
      { onConflict: "organization_id,user_id" },
    );
    expect(tech.error).toBeNull();
    clientId = await insertRow(org.admin, "clients", {
      organization_id: org.orgId,
      display_name: "A real customer",
      account_type: "residential",
      active: true,
    });
  }, 120_000);

  afterAll(async () => {
    await org?.cleanup();
  });

  it("refuses the owner of a real business, who loses nothing", async () => {
    const before = await business();
    expect(isDemoOrganization(before)).toBe(false);

    const r = await reseed(org.owner);

    expect(r.error?.code).toBe("42501");
    expect(r.error?.message).toContain("only available on demo accounts");
    expect(await clientIds()).toEqual([clientId]);
    // The seed's first write fills in blank branding; that did not happen either.
    expect(await business()).toEqual(before);
  });

  it("still reseeds a demo account for its owner", async () => {
    await setComped(true);
    try {
      expect(isDemoOrganization(await business())).toBe(true);

      const r = await reseed(org.owner);

      expect(r.error).toBeNull();
      const after = await clientIds();
      expect(after).not.toContain(clientId);
      expect(after.length).toBeGreaterThan(0);
    } finally {
      await setComped(false);
    }
  }, 120_000);
});
