// The platform reads who signed in and who changed roles (#1129, section B).
//
// Pins 20261202040000: a platform-admin-only definer function over
// auth.audit_log_entries, and a role-change history written only by triggers.
// Runs tests/sql/the-platform-reads-who-signed-in.proof.sql against a real
// database when one answers (skipped, loudly, when none does).

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

// A proof waits its turn behind others (tests/the-proofs-take-turns.test.ts).
vi.setConfig({ testTimeout: 300_000 });

const ROOT = join(__dirname, "..");
const NAME = "the-platform-reads-who-signed-in-and-who-changed-roles";
const VERSION = "20261202040000";
const MIGRATION = join(ROOT, `supabase/migrations/${VERSION}_${NAME}.sql`);
const PROOF = join(ROOT, "tests/sql/the-platform-reads-who-signed-in.proof.sql");

describe("the user-log migration, as a file", () => {
  const sql = existsSync(MIGRATION) ? readFileSync(MIGRATION, "utf8") : "";
  const code = sql.replace(/^\s*--.*$/gm, "");

  it("has its migration, rollback and proof, holds its version alone, and says it is not applied", () => {
    for (const f of [
      MIGRATION,
      join(ROOT, `supabase/rollback/${VERSION}_${NAME}.down.sql`),
      PROOF,
      join(ROOT, `supabase/proofs/${VERSION}-the-platform-reads-who-signed-in.sql`),
    ]) {
      expect(existsSync(f), f).toBe(true);
    }
    const files = readdirSync(join(ROOT, "supabase/migrations")).filter((f) => f.endsWith(".sql"));
    expect(files.filter((f) => f.startsWith(VERSION))).toEqual([`${VERSION}_${NAME}.sql`]);
    expect(sql).toMatch(/PROPOSED MIGRATION\. File only/);
  });

  it("refuses a non-admin inside the function, with a fixed search path, to authenticated only", () => {
    expect(code).toMatch(/SECURITY DEFINER\s+SET search_path = pg_catalog, public/);
    expect(code).toMatch(/NOT public\.is_platform_admin\(auth\.uid\(\)\)[\s\S]*?RAISE EXCEPTION 'Forbidden'/);
    expect(code).toMatch(/REVOKE ALL ON FUNCTION public\.platform_auth_log\([^)]*\) FROM PUBLIC, anon, authenticated;/);
    expect(code).toMatch(/GRANT EXECUTE ON FUNCTION public\.platform_auth_log\([^)]*\) TO authenticated;/);
  });

  it("returns five plain columns and never the payload or a token", () => {
    const returns = code.slice(code.indexOf("RETURNS TABLE"), code.indexOf("LANGUAGE plpgsql"));
    expect(returns).toMatch(/logged_at[\s\S]*action[\s\S]*actor_email[\s\S]*user_id[\s\S]*ip_address/);
    expect(returns).not.toMatch(/payload|token|traits/i);
    expect(code).toMatch(/NOT IN \('token_refreshed', 'token_revoked'\)/);
  });

  it("gives the history table no write policy and leaves the owner-keeping trigger alone", () => {
    expect(code).not.toMatch(/CREATE POLICY[^;]*FOR (INSERT|UPDATE|DELETE|ALL)/i);
    expect(code).not.toMatch(/(CREATE|DROP|ALTER)\s+(OR REPLACE\s+)?(TRIGGER|FUNCTION)[^;]*(user_roles_keeps_an_active_owner|tg_keep_an_active_owner)/i);
    expect(code).toMatch(/AFTER UPDATE OF role ON public\.user_roles/);
  });
});

const DB_URL =
  process.env.WEBHOOKS_PROOF_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54422/postgres";

function findPsql(): string | null {
  for (const p of ["psql", "/opt/homebrew/opt/libpq/bin/psql", "/opt/homebrew/opt/postgresql@17/bin/psql"]) {
    if (spawnSync(p, ["--version"], { encoding: "utf8" }).status === 0) return p;
  }
  return null;
}
const psql = findPsql();
const reachable =
  !!psql &&
  spawnSync(psql, [DB_URL, "-XAtc", "select 1"], { encoding: "utf8", timeout: 5_000 }).stdout?.trim() === "1";
if (!reachable) {
  console.warn(`\n  SKIPPED: the ${NAME} proof did NOT run (no database at ${DB_URL}).\n`);
}

describe.skipIf(!reachable)("the user-log migration, in a real database", () => {
  it("refuses a non-admin, hides tokens, writes history by trigger only, and the check is what refuses", () => {
    const r = spawnSync(psql!, [DB_URL, "-X", "-f", PROOF], { encoding: "utf8", timeout: 300_000 });
    const out = `${r.stdout}\n${r.stderr}`;
    expect(r.status, out).toBe(0);
    expect(out).not.toMatch(/PROOF FAILED|PROOF INCONCLUSIVE/);
    expect(out).toMatch(/ALL USER LOG PROOFS PASSED/);
  });
});
