// Invites are read signed-in or by the server.
//
// Every signed-out screen that needs an invitation asks a server function on
// the service role, so anon needs no grant on org_invites. The first half pins
// that; the SQL half runs
// tests/sql/invites-are-read-signed-in-or-by-the-server.proof.sql against the
// local stack when one answers.

import { describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.setConfig({ testTimeout: 300_000 });

const ROOT = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const NAME = "20261130140000_invites-are-read-signed-in-or-by-the-server";
const MIGRATION = join(ROOT, "supabase/migrations", `${NAME}.sql`);
const ROLLBACK = join(ROOT, "supabase/rollback", `${NAME}.down.sql`);
const PROOF = join(ROOT, "tests/sql/invites-are-read-signed-in-or-by-the-server.proof.sql");
const DB_URL =
  process.env.WEBHOOKS_PROOF_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54422/postgres";

/** One declaration, up to the next top-level one. */
const declaration = (file: string, start: string) => {
  const src = read(file);
  const at = src.indexOf(start);
  expect(at, `${start} in ${file}`).toBeGreaterThan(-1);
  const rest = src.slice(at + start.length);
  const end = rest.search(/\n(export |async function |function )/);
  return rest.slice(0, end === -1 ? undefined : end);
};

describe("signed-out invitation reads go through the server", () => {
  // Since #1110 it reads no invitation at all; any read it gains goes through
  // the service role.
  it("checkEmailAccount reads invitations only with the service role", () => {
    const fn = declaration("src/lib/auth-entry.functions.ts", "export const checkEmailAccount");
    const reads = fn.match(/\.from\("org_invites"\)/g) ?? [];
    const serverReads = fn.match(/\(supabaseAdmin as any\)\s*\.from\("org_invites"\)/g) ?? [];
    expect(serverReads.length).toBe(reads.length);
  });

  it("lookupInviteByToken hands lookupStaffInvite the service role", () => {
    const file = "src/lib/platform-onboarding.functions.ts";
    const fn = declaration(file, "export const lookupInviteByToken");
    expect(fn).toMatch(
      /supabaseAdmin \} = await import\("@\/integrations\/supabase\/client\.server"\)/,
    );
    expect(fn).toMatch(/return lookupStaffInvite\(supabaseAdmin, data\.token\)/);
    expect(read(file).match(/lookupStaffInvite\(/g)).toHaveLength(2);
  });
});

function findPsql(): string | null {
  for (const p of [
    "psql",
    "/opt/homebrew/opt/libpq/bin/psql",
    "/opt/homebrew/opt/postgresql@18/bin/psql",
    "/opt/homebrew/opt/postgresql@17/bin/psql",
    "/usr/local/opt/libpq/bin/psql",
  ]) {
    const r = spawnSync(p, ["--version"], { encoding: "utf8" });
    if (r.status === 0) return p;
  }
  return null;
}

const psql = findPsql();
const reachable =
  !!psql &&
  spawnSync(psql, [DB_URL, "-XAtc", "select 1"], {
    encoding: "utf8",
    timeout: 5_000,
  }).stdout?.trim() === "1";

if (!reachable) {
  console.warn(
    `\n  SKIPPED: the invite-grant proofs did NOT run. ${psql ? `No database answered at ${DB_URL}.` : "psql was not found."}\n` +
      "  Start the local stack (supabase start) or set WEBHOOKS_PROOF_DB_URL to run them.\n",
  );
}

describe.skipIf(!reachable)("invite grants, in a real database", () => {
  it("signed out is refused; signed in, the server and accepting are unchanged", () => {
    const r = spawnSync(
      psql!,
      [DB_URL, "-X", "-v", `migration=${MIGRATION}`, "-v", `rollback=${ROLLBACK}`, "-f", PROOF],
      { encoding: "utf8", timeout: 300_000 },
    );
    const out = `${r.stdout}\n${r.stderr}`;
    expect(r.status, out).toBe(0);
    expect(out).not.toMatch(/PROOF FAILED/);
    expect(out.match(/NOTICE:\s+ok: /g)?.length, out).toBe(6);
    expect(out).toMatch(/ALL INVITE-GRANT PROOFS PASSED/);
  });
});
