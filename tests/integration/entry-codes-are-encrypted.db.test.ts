/** Entry codes are stored encrypted, and the people who could read them still
 *  can (#1221, migration 20261209160000).
 *
 *  Local stack only. CI builds the database from migrations before running
 *  this suite; skipped without TEST_SUPABASE_* env. */
import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openPropertyCodes } from "../../src/lib/property-codes.server";
import { dbEnabled, makeWalkOrg, makeWalkVisit, type WalkOrg } from "../support/walk-db";

const PLAIN = {
  gate_code: "*8080#",
  lock_box_code: "4471",
  key_location: "Blue pot, café side 🐕",
  key_tag: "K-12",
  alarm_notes: "Panel by the door, 0000 then Off",
};
const FIELDS = Object.keys(PLAIN) as Array<keyof typeof PLAIN>;

let org: WalkOrg;
let propertyId: string;

describe.skipIf(!dbEnabled)("entry codes are encrypted in the database", () => {
  beforeAll(async () => {
    org = await makeWalkOrg("Entry codes");
    ({ propertyId } = await makeWalkVisit(org, {
      assignedStaffId: org.walker.staffId,
      lockBoxCode: PLAIN.lock_box_code,
      gateCode: PLAIN.gate_code,
    }));
    // The office writes with its own token, as the app does.
    const { error } = await org.owner.client
      .from("properties")
      .update({ key_location: PLAIN.key_location, alarm_notes: PLAIN.alarm_notes })
      .eq("id", propertyId);
    if (error) throw new Error(error.message);
  });

  afterAll(async () => {
    if (org) await org.cleanup();
  });

  const stored = async (id = propertyId) => {
    const { data, error } = await org.admin
      .from("properties")
      .select(FIELDS.join(", "))
      .eq("id", id)
      .single();
    if (error) throw new Error(error.message);
    return data as unknown as Record<keyof typeof PLAIN, string | null>;
  };
  const codes = async (client: WalkOrg["admin"], id = propertyId) =>
    client.rpc("property_access_codes", { _property_ids: [id] });

  it("the columns hold ciphertext, inserted or updated, even for the service role", async () => {
    const row = await stored();
    for (const f of FIELDS) {
      expect(row[f], f).toMatch(/^enc1:[A-Za-z0-9+/=]+$/);
      expect(row[f], f).not.toContain(PLAIN[f]);
    }
  });

  it("the office and today's walker read the plain values; others do not", async () => {
    for (const who of [org.owner, org.walker]) {
      const { data, error } = await codes(who.client);
      expect(error).toBeNull();
      expect(data).toEqual([{ property_id: propertyId, ...PLAIN }]);
    }
    expect((await codes(org.otherWalker.client)).data).toEqual([]);
    expect((await codes(org.anon)).error).not.toBeNull();
  });

  it("the server reader opens them, and no signed-in or anonymous caller may use it", async () => {
    await expect(openPropertyCodes(org.admin, [{ id: propertyId, gate_code: "" }])).resolves.toEqual(
      [{ id: propertyId, gate_code: PLAIN.gate_code }],
    );
    for (const client of [org.owner.client, org.walker.client, org.anon]) {
      const { data, error } = await client.rpc("property_codes_for_server", {
        _property_ids: [propertyId],
      });
      expect(error).not.toBeNull();
      expect(data).toBeNull();
    }
  });

  it("the technician's own calendar link carries them when the owner turned codes on", async () => {
    await org.admin
      .from("organizations")
      .update({ calendar_feed_access_codes: true })
      .eq("id", org.orgId);
    const hash = createHash("sha256").update(randomBytes(32)).digest("hex");
    const minted = await org.walker.client.rpc("calendar_feed_rotate", {
      _scope: "mine",
      _token_hash: hash,
    });
    expect(minted.error).toBeNull();
    const { data, error } = await org.admin.rpc("calendar_feed_events", { _token_hash: hash });
    expect(error).toBeNull();
    expect((data as { events: unknown[] }).events[0]).toMatchObject({
      gate_code: PLAIN.gate_code,
      lock_box_code: PLAIN.lock_box_code,
      key_location: PLAIN.key_location,
    });
  });

  it("an edit to something else leaves the ciphertext alone, and clearing still clears", async () => {
    const before = await stored();
    await org.owner.client.from("properties").update({ label: "Home" }).eq("id", propertyId);
    expect(await stored()).toEqual(before);
    // A restore or a save that sends the stored value back keeps it.
    await org.admin
      .from("properties")
      .update({ gate_code: before.gate_code })
      .eq("id", propertyId);
    expect((await stored()).gate_code).toBe(before.gate_code);

    const { propertyId: other } = await makeWalkVisit(org, { gateCode: "1234" });
    await org.owner.client.from("properties").update({ gate_code: null }).eq("id", other);
    expect((await stored(other)).gate_code).toBeNull();
  });

  it("a ciphertext copied onto another property does not open there", async () => {
    const { propertyId: other } = await makeWalkVisit(org, {});
    const theirs = (await stored()).gate_code!;
    const { error } = await org.owner.client
      .from("properties")
      .update({ gate_code: theirs })
      .eq("id", other);
    expect(error).toBeNull();
    const { data } = await codes(org.owner.client, other);
    // It is treated as typed text: the reader gets the string back, not the code.
    expect((data as Array<{ gate_code: string }>)[0].gate_code).toBe(theirs);
  });

  it("keeps the length limits on what was typed", async () => {
    const save = (patch: Record<string, string>) =>
      org.owner.client.from("properties").update(patch).eq("id", propertyId);
    expect((await save({ key_tag: "t".repeat(40) })).error).toBeNull();
    expect((await save({ key_tag: "t".repeat(41) })).error?.message).toMatch(/key_tag_length/);
    expect((await save({ alarm_notes: "a".repeat(501) })).error?.message).toMatch(
      /alarm_notes_length/,
    );
  });
});
