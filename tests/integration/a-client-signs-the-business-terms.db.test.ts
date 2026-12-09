/** Client agreements against a database built from the migrations
 *  (20261208210000):
 *
 *    * the office writes agreements; a technician and another business cannot;
 *    * new words are a new version, and an old copy keeps the words signed;
 *    * a signature is the database's own copy of the text, made once;
 *    * only the business's own staff read it, a technician only for a client
 *      on their route, and nobody reads the address it came from;
 *    * no signed-in user and not the service role can add, change or delete a
 *      signed copy, and deleting the client is refused while one exists;
 *    * the account purge and deleting the whole business still remove them;
 *    * the demo reseed clears a demo account's copies, and is refused whole
 *      for a business that is not a demo;
 *    * undoing an import that added a signed client is refused and keeps both.
 *
 *  Local stack only; skipped without TEST_SUPABASE_* env. */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbEnabled, insertRow, makeWalkOrg, makeWalkVisit, type WalkOrg } from "../support/walk-db";
import { loadPortalAgreements, signFromPortal } from "@/lib/portal-agreements.server";
import { loadUnsignedRequired } from "@/lib/agreements-read.server";

const PG_URL = process.env.TEST_SUPABASE_DB_URL;
const WORDS = "I give the sitter my key.\nCafé rules apply.";

let org: WalkOrg;
let other: WalkOrg;
let clientId: string;
let unrouted: string;
let agreementId: string;

const session = () => ({ clientId, organizationId: org.orgId });
const sign = (version: number, over: Partial<{ agreementId: string; name: string }> = {}) =>
  signFromPortal(org.admin, session(), {
    agreementId,
    version,
    name: "Dana Client",
    ip: "203.0.113.9",
    userAgent: "test-agent",
    ...over,
  });
const copies = async () => {
  const { data, error } = await org.admin
    .from("agreement_signatures")
    .select(
      "id, client_id, agreement_id, version, title, body, body_sha256, signer_name, signed_at",
    )
    .eq("client_id", clientId)
    .order("version");
  if (error) throw new Error(error.message);
  return data as unknown as Array<Record<string, any>>;
};

describe.skipIf(!dbEnabled)("client agreements", () => {
  beforeAll(async () => {
    org = await makeWalkOrg("Agreements");
    other = await makeWalkOrg("Agreements elsewhere");
    clientId = (await makeWalkVisit(org, { assignedStaffId: org.walker.staffId })).clientId;
    unrouted = await insertRow(org.admin, "clients", {
      organization_id: org.orgId,
      display_name: "Never visited",
      account_type: "residential",
      active: true,
    });
    const made = await org.owner.client
      .from("client_agreements")
      .insert({
        organization_id: org.orgId,
        title: "Key waiver",
        body: WORDS,
        required_before_first_visit: true,
        version: 9,
      })
      .select("id, version")
      .single();
    if (made.error) throw new Error(made.error.message);
    expect(made.data.version).toBe(1);
    agreementId = made.data.id;
  });

  afterAll(async () => {
    // Deleting the business takes its signed copies with it.
    if (org) {
      await org.cleanup();
      const left = await org.admin
        .from("agreement_signatures")
        .select("id")
        .eq("organization_id", org.orgId);
      expect(left.data).toEqual([]);
    }
    if (other) await other.cleanup();
  });

  it("only the office writes agreements, and nobody deletes one", async () => {
    const row = { organization_id: org.orgId, title: "Mine", body: "text" };
    for (const client of [org.walker.client, other.owner.client, org.anon]) {
      expect((await client.from("client_agreements").insert(row)).error).not.toBeNull();
      await client.from("client_agreements").update({ body: "changed" }).eq("id", agreementId);
    }
    await org.owner.client.from("client_agreements").delete().eq("id", agreementId);
    const now = await org.admin
      .from("client_agreements")
      .select("body, version")
      .eq("id", agreementId)
      .single();
    expect(now.data).toEqual({ body: WORDS, version: 1 });
    const seen = await other.owner.client.from("client_agreements").select("id");
    expect(seen.data).toEqual([]);
  });

  it("shows as unsigned until signed, to the portal and the visit screens", async () => {
    const portal = await loadPortalAgreements(org.admin, session());
    expect(portal.unsigned.map((a) => a.id)).toEqual([agreementId]);
    expect(await loadUnsignedRequired(org.walker.client, [clientId])).toEqual({
      [clientId]: ["Key waiver"],
    });
    expect(await loadUnsignedRequired(other.owner.client, [clientId])).toEqual({});
    expect(await loadUnsignedRequired(org.otherWalker.client, [clientId])).toEqual({});
  });

  it("refuses a stale version, a blank name and another business's agreement", async () => {
    await expect(sign(2)).rejects.toThrow(/wording changed/i);
    await expect(sign(1, { name: " " })).rejects.toThrow(/full name/i);
    const theirs = await insertRow(other.admin, "client_agreements", {
      organization_id: other.orgId,
      title: "Theirs",
      body: "text",
    });
    await expect(sign(1, { agreementId: theirs })).rejects.toThrow(/no longer/i);
    expect(await copies()).toEqual([]);
  });

  it("keeps the words, their hash, the name and the date, once", async () => {
    await sign(1);
    await sign(1, { name: "Somebody Else" });
    const rows = await copies();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      version: 1,
      title: "Key waiver",
      body: WORDS,
      signer_name: "Dana Client",
      body_sha256: createHash("sha256").update(WORDS, "utf8").digest("hex"),
    });
    expect(Date.parse(rows[0].signed_at)).toBeGreaterThan(Date.now() - 60_000);
    expect(await loadUnsignedRequired(org.owner.client, [clientId, unrouted])).toEqual({
      [unrouted]: ["Key waiver"],
    });
  });

  it("is read by the business's own staff and nobody else", async () => {
    const read = async (client: WalkOrg["anon"]) =>
      (await client.from("agreement_signatures").select("id").eq("client_id", clientId)).data ?? [];
    expect(await read(org.owner.client)).toHaveLength(1);
    expect(await read(org.walker.client)).toHaveLength(1);
    expect(await read(org.otherWalker.client)).toHaveLength(0);
    expect(await read(other.owner.client)).toHaveLength(0);
    expect(await read(org.anon)).toHaveLength(0);
    const address = await org.owner.client.from("agreement_signatures").select("ip, user_agent");
    expect(address.error).not.toBeNull();
  });

  it("cannot be added, changed or deleted, by anyone the app signs in as", async () => {
    const before = await copies();
    for (const client of [org.owner.client, org.anon, org.admin]) {
      const t = () => client.from("agreement_signatures");
      expect(
        (await t().update({ signer_name: "Forged" }).eq("client_id", clientId)).error,
      ).not.toBeNull();
      expect((await t().delete().eq("client_id", clientId)).error).not.toBeNull();
      expect((await t().insert({ ...before[0], id: undefined, version: 7 })).error).not.toBeNull();
    }
    for (const client of [org.owner.client, org.anon]) {
      const rpc = await client.rpc("portal_sign_agreement", {
        _client_id: clientId,
        _agreement_id: agreementId,
        _version: 1,
        _signer_name: "Forged Name",
      });
      expect(rpc.error).not.toBeNull();
    }
    const gone = await org.admin.from("clients").delete().eq("id", clientId);
    expect(gone.error?.message).toMatch(/signed agreement|violates/i);
    expect(await copies()).toEqual(before);
  });

  it("new words are a new version; the old copy is untouched", async () => {
    const t = () => org.owner.client.from("client_agreements");
    await t().update({ required_before_first_visit: true, active: true }).eq("id", agreementId);
    await t().update({ body: "New words." }).eq("id", agreementId);
    const now = await t().select("version").eq("id", agreementId).single();
    expect(now.data?.version).toBe(2);
    const portal = await loadPortalAgreements(org.admin, session());
    expect(portal.unsigned.map((a) => a.version)).toEqual([2]);
    expect(portal.signed.map((s) => s.body)).toEqual([WORDS]);
    await sign(2);
    expect((await copies()).map((r) => r.body)).toEqual([WORDS, "New words."]);
  });

  it("switched off, it asks nobody", async () => {
    await org.owner.client
      .from("client_agreements")
      .update({ active: false })
      .eq("id", agreementId);
    expect((await loadPortalAgreements(org.admin, session())).unsigned).toEqual([]);
    expect(await loadUnsignedRequired(org.owner.client, [unrouted])).toEqual({});
    await expect(sign(2)).rejects.toThrow(/no longer/i);
  });

  it("the account purge may still remove them", () => {
    // What purge_locked_account does, rolled back: it sets this marker, then
    // deletes by business.
    const r = spawnSync("psql", [PG_URL!, "-X", "-A", "-t", "-v", "ON_ERROR_STOP=1"], {
      encoding: "utf8",
      input: `BEGIN;
SELECT set_config('app.allow_protected_org_write', '1', true);
DELETE FROM public.agreement_signatures WHERE organization_id = '${org.orgId}';
SELECT count(*) FROM public.agreement_signatures WHERE organization_id = '${org.orgId}';
ROLLBACK;`,
    });
    expect(r.stderr).toBe("");
    expect(r.stdout.trim().split("\n")).toContain("0");
  });

  it("undoing an import cannot delete a client who has since signed", async () => {
    const batch = await insertRow(org.admin, "import_batches", {
      organization_id: org.orgId,
      source: "jobber",
      created_by: org.owner.userId,
      status: "committed",
      committed_at: new Date().toISOString(),
    });
    const imported = await org.admin
      .from("clients")
      .update({ import_batch_id: batch })
      .eq("id", clientId);
    expect(imported.error).toBeNull();
    // Without its visit, nothing but the signed copy holds the client.
    expect((await org.admin.from("visits").delete().eq("client_id", clientId)).error).toBeNull();
    const before = await copies();
    const undo = await org.owner.client.rpc("undo_import_batch", { _batch_id: batch });
    expect(undo.error?.message).toMatch(/signed agreement stays/i);
    expect(await copies()).toEqual(before);
    const after = await org.admin.from("import_batches").select("undone_at").eq("id", batch);
    expect(after.data).toEqual([{ undone_at: null }]);
  });

  const comp = (orgId: string) => {
    const r = spawnSync("psql", [PG_URL!, "-X", "-v", "ON_ERROR_STOP=1"], {
      encoding: "utf8",
      input: `BEGIN;
SELECT set_config('app.allow_protected_org_write', '1', true);
UPDATE public.organizations SET is_comped = true WHERE id = '${orgId}';
COMMIT;`,
    });
    expect(r.stderr).toBe("");
  };

  it("the demo reseed is refused for a real business and works for a demo", async () => {
    const before = await copies();
    expect(before.length).toBeGreaterThan(0);
    const refused = await org.owner.client.rpc("seed_demo_org", { _org_id: org.orgId });
    expect(refused.error?.message).toMatch(/only available on demo accounts/i);
    expect(await copies()).toEqual(before);

    // Another demo's reseed leaves this business's copies alone.
    comp(other.orgId);
    const theirs = await other.owner.client.rpc("seed_demo_org", { _org_id: other.orgId });
    expect(theirs.error).toBeNull();
    expect(await copies()).toEqual(before);

    comp(org.orgId);
    const reseeded = await org.owner.client.rpc("seed_demo_org", { _org_id: org.orgId });
    expect(reseeded.error).toBeNull();
    expect(await copies()).toEqual([]);

    // The marker did not outlive the reseed: a demo client's copy is kept again.
    const again = await org.admin
      .from("clients")
      .select("id")
      .eq("organization_id", org.orgId)
      .limit(1)
      .single();
    const agreement = await org.owner.client
      .from("client_agreements")
      .insert({ organization_id: org.orgId, title: "Demo", body: "Demo words." })
      .select("id")
      .single();
    await signFromPortal(
      org.admin,
      { clientId: again.data!.id, organizationId: org.orgId },
      {
        agreementId: agreement.data!.id,
        version: 1,
        name: "Demo Client",
        ip: null,
        userAgent: null,
      },
    );
    const gone = await org.admin.from("clients").delete().eq("id", again.data!.id);
    expect(gone.error?.message).toMatch(/signed agreement|violates/i);
    const second = await org.owner.client.rpc("seed_demo_org", { _org_id: org.orgId });
    expect(second.error).toBeNull();
  });
});
