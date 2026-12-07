// #1219: turning a person off took their access away and left them signed in,
// with their phone still registered for notifications.
import { describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

// A proof waits its turn for the shared lock (the-proofs-take-turns.test.ts).
vi.setConfig({ testTimeout: 300_000 });

const ROOT = join(import.meta.dirname, "..");
const DB_URL =
  process.env.SIGN_OUT_PROOF_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54422/postgres";
const MIGRATION = join(
  ROOT,
  "supabase/migrations/20261206210000_turning-a-person-off-signs-them-out.sql",
);
const PROOF = join(ROOT, "tests/sql/turning-a-person-off-signs-them-out.proof.sql");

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
    `\n  SKIPPED: the sign-out proof did NOT run. ${psql ? `No database answered at ${DB_URL}.` : "psql was not found."}\n` +
      "  Start the local stack (supabase start) or set SIGN_OUT_PROOF_DB_URL to run it.\n",
  );
}

describe.skipIf(!reachable)("turning a person off signs them out, in a real database", () => {
  it("ends their sessions and devices, and nobody else's", () => {
    const r = spawnSync(psql!, [DB_URL, "-X", "-v", `migration=${MIGRATION}`, "-f", PROOF], {
      encoding: "utf8",
      timeout: 300_000,
    });
    const out = `${r.stdout}\n${r.stderr}`;
    expect(r.status, out).toBe(0);
    expect(out).not.toMatch(/PROOF FAILED/);
    for (const ok of [
      "ok: a person turned off keeps no session, refresh token or push registration",
      "ok: somebody still on elsewhere stays signed in and loses this business's device",
      "ok: nobody else is touched",
      "ok: nobody can call it directly",
    ]) {
      expect(out, out).toContain(ok);
    }
  });
});
