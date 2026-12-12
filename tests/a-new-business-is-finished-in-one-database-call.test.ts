import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// #1270 part 2. After the password, a new owner waited on a chain of server
// round trips (invite check, business, contact, marker, coupon). They are one
// database function now; these pin what it must keep, and that the app still
// works before the migration is applied.

const ROOT = join(import.meta.dirname, "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const sql = read(
  "supabase/migrations/20261209190000_a-new-business-is-finished-in-one-database-call.sql",
);
const down = read(
  "supabase/rollback/20261209190000_a-new-business-is-finished-in-one-database-call.down.sql",
);
const src = read("src/lib/org.functions.ts");
const handler = src.slice(
  src.indexOf("export const bootstrapOrganization"),
  src.indexOf("export const recordSmsConsent"),
);
const fn = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION"), sql.indexOf("$function$;"));

describe("the database function", () => {
  it("is SECURITY DEFINER with a pinned search_path and acts only for auth.uid()", () => {
    expect(fn).toMatch(/SECURITY DEFINER/);
    expect(fn).toMatch(/SET search_path TO 'public', 'pg_temp'/);
    expect(fn).toMatch(/_uid uuid := auth\.uid\(\)/);
    expect(fn).toMatch(/IF _uid IS NULL THEN\s+RAISE EXCEPTION 'Not authenticated'/);
    // No argument names a user or a business: it cannot be pointed at another.
    const args = fn.slice(fn.indexOf("("), fn.indexOf("RETURNS"));
    expect(args).not.toMatch(/user|uid|org_id|organization_id/i);
  });

  it("grants authenticated only; anon and public are revoked", () => {
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.bootstrap_organization_and_finish\([^)]*\)\s+FROM PUBLIC, anon;/,
    );
    expect(sql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.bootstrap_organization_and_finish\([^)]*\)\s+TO authenticated;/,
    );
    expect(sql).not.toMatch(/TO[^;]*(service_role|anon|PUBLIC)\s*;/);
  });

  it("ends with assertions that stop the migration if any of that is not so", () => {
    const check = sql.slice(sql.indexOf("DO $check$"));
    for (const what of [
      "prosecdef",
      "search_path",
      "auth.uid()",
      "'anon'",
      "'public'",
      "'authenticated'",
    ]) {
      expect(check).toContain(what);
    }
    expect(check.match(/RAISE EXCEPTION/g)!.length).toBeGreaterThanOrEqual(5);
  });

  it("refuses an invited address before making a business, with the same sentence", () => {
    expect(fn.indexOf("pending invitation")).toBeGreaterThan(-1);
    expect(fn.indexOf("pending invitation")).toBeLessThan(
      fn.indexOf("public.bootstrap_organization("),
    );
    expect(fn).toContain(
      "This email has a pending invitation to join %. Open the link in that invitation email to join, or ask them to cancel the invitation first.",
    );
  });

  it("only the contact write can fail the signup; marker and coupon never do", () => {
    const contact = fn.slice(fn.indexOf("The contact write"), fn.indexOf("The signup is finished"));
    expect(contact).toMatch(/EXCEPTION WHEN OTHERS THEN\s+_contact_error := SQLERRM/);
    const rest = fn.slice(
      fn.indexOf("The signup is finished"),
      fn.indexOf("RETURN jsonb_build_object"),
    );
    expect(rest.match(/EXCEPTION WHEN OTHERS THEN/g)!.length).toBe(2);
    expect(rest).not.toMatch(/_contact_error/);
  });

  it("fills contact fields only where blank, and only with a whole number", () => {
    expect(fn).toMatch(/contact_email IS NULL/);
    expect(fn).toMatch(/contact_phone IS NULL OR contact_phone = ''/);
    expect(fn).toMatch(/phone IS NULL OR phone = ''/);
    expect(fn).toMatch(/regexp_replace\(_phone_clean, '\\D', '', 'g'\)\) >= 7/);
  });

  it("keeps the coupon only while empty and audits it", () => {
    expect(fn).toMatch(/signup_promo_code IS NULL/);
    expect(fn).toContain("'signup_promo_captured'");
  });

  it("ignores a phone longer than 40 characters, as bootstrapSchema does", () => {
    expect(fn).toMatch(/char_length\(_phone_clean\) <= 40/);
    const guard = fn.slice(
      fn.indexOf("_phone_clean := trim"),
      fn.indexOf("EXCEPTION WHEN OTHERS THEN"),
    );
    expect(guard.indexOf("<= 40")).toBeLessThan(guard.indexOf("UPDATE public.organizations"));
  });

  it("writes contact, coupon and audit only for an owner of the returned business", () => {
    expect(fn).toMatch(
      /_is_owner := EXISTS \(SELECT 1 FROM public\.user_roles\s+WHERE user_id = _uid AND organization_id = _org_id\s+AND role = 'owner'\)/,
    );
    expect(fn).toMatch(/IF _is_owner AND _email IS NOT NULL/);
    expect(fn).toMatch(/IF _is_owner AND char_length\(_phone_clean\)/);
    expect(fn).toMatch(/IF _coupon IS NOT NULL AND _is_owner THEN/);
    // The audit row sits inside the coupon block, so it is owner-only too.
    const coupon = fn.slice(fn.indexOf("_coupon IS NOT NULL AND _is_owner"));
    expect(coupon).toContain("platform_admin_audit");
    // The marker is the caller's own and is not gated.
    const marker = fn.slice(fn.indexOf("The signup is finished"), fn.indexOf("Coupon capture"));
    expect(marker).not.toContain("_is_owner");
  });

  it("asserts the owner gate and the phone cap at the end of the migration", () => {
    const check = sql.slice(sql.indexOf("DO $check$"));
    expect(check).toContain("_is_owner");
    expect(check).toContain("char_length(_phone_clean) <= 40");
  });

  it("has a rollback that drops only the function", () => {
    expect(down).toMatch(
      /DROP FUNCTION IF EXISTS public\.bootstrap_organization_and_finish\(text, text, text, jsonb, text, text, text\)/,
    );
    expect(down).not.toMatch(/DROP TABLE|DELETE FROM|TRUNCATE/i);
  });
});

describe("bootstrapOrganization uses it, and still works without it", () => {
  it("makes the one call with the same inputs", () => {
    expect(handler).toContain('"bootstrap_organization_and_finish"');
    for (const a of [
      "_org_name",
      "_display_name",
      "_ref_code",
      "_utm",
      "_timezone",
      "_phone",
      "_coupon_code",
    ]) {
      expect(handler).toContain(a);
    }
  });

  it("falls back to the step-by-step path on PGRST202 or 42883, and raises anything else", () => {
    expect(src).toMatch(/BOOTSTRAP_NOT_APPLIED = new Set\(\["PGRST202", "42883"\]\)/);
    expect(handler).toMatch(
      /!BOOTSTRAP_NOT_APPLIED\.has\(oneCallError\.code \?\? ""\)\) throw new Error\(oneCallError\.message\)/,
    );
    // The old path is still there, after the one call.
    expect(handler.indexOf("bootstrap_organization_and_finish")).toBeLessThan(
      handler.indexOf('supabase.rpc("bootstrap_organization"'),
    );
  });

  it("throws on a contact error, but runs the service line best-effort", () => {
    expect(handler).toMatch(/if \(r\.contact_error\) \{[\s\S]*?throw new Error/);
    expect(handler).toMatch(/applyRequestedLine\(!r\.was_member, r\.organization_id\)/);
    const line = handler.slice(
      handler.indexOf("const applyRequestedLine"),
      handler.indexOf("One database call"),
    );
    expect(line).toMatch(/catch \(e\)[\s\S]*continuing without it/);
  });

  it("clears the marker the old way when the function could not", () => {
    expect(handler).toMatch(/r\.marker_cleared === false/);
    const at = handler.indexOf("r.marker_cleared === false");
    const block = handler.slice(at, handler.indexOf("applyRequestedLine(!r.was_member"));
    expect(block).toContain("clearSignupMarker(supabaseAdmin, userId)");
  });

  it("classifies the promo code before the call, and an invalid one never blocks", () => {
    expect(handler.indexOf("lookupSignupCode")).toBeLessThan(
      handler.indexOf("bootstrap_organization_and_finish"),
    );
    expect(handler).toMatch(/signup code classification failed \(continuing without it\)/);
  });
});
