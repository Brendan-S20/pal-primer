// An invitation is accepted through its link.
//
// Pins 20261130120000: it redefines accept_org_invite_for_current_user so the
// no-token path accepts only an account already on the inviting business's
// staff (#765), and keeps every other branch of 20261118030000. Runs
// tests/sql/an-invitation-is-accepted-through-its-link.proof.sql against a
// real database when one answers (skipped, loudly, when none does).

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

// A proof waits its turn behind others (tests/the-proofs-take-turns.test.ts).
vi.setConfig({ testTimeout: 300_000 });

const ROOT = join(__dirname, "..");
const NAME = "an-invitation-is-accepted-through-its-link";
const VERSION = "20261130120000";
const MIGRATION = join(ROOT, `supabase/migrations/${VERSION}_${NAME}.sql`);
const PREVIOUS = join(
  ROOT,
  "supabase/migrations/20261118030000_an-invite-is-not-blocked-by-a-membership-that-is-over.sql",
);
const PROOF = join(ROOT, "tests/sql/an-invitation-is-accepted-through-its-link.proof.sql");

const fnBody = (sql: string) =>
  sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.accept_org_invite_for_current_user"));

describe("the invitation-link migration, as a file", () => {
  const sql = existsSync(MIGRATION) ? readFileSync(MIGRATION, "utf8") : "";

  it("has its migration, rollback, proof and CI wrapper, and says it is not applied", () => {
    for (const f of [
      MIGRATION,
      join(ROOT, `supabase/rollback/${VERSION}_${NAME}.down.sql`),
      PROOF,
      join(ROOT, `supabase/proofs/${VERSION}-${NAME}.sql`),
    ]) {
      expect(existsSync(f), f).toBe(true);
    }
    expect(sql).toMatch(/PROPOSED MIGRATION/);
  });

  it("holds its version alone", () => {
    const files = readdirSync(join(ROOT, "supabase/migrations")).filter((f) => f.endsWith(".sql"));
    expect(files.filter((f) => f.startsWith(VERSION))).toEqual([`${VERSION}_${NAME}.sql`]);
  });

  it("changes only the no-token match: the rest is 20261118030000's", () => {
    const now = fnBody(sql);
    const before = fnBody(readFileSync(PREVIOUS, "utf8"));
    const tail = (s: string) => {
      const at = s.indexOf("IF _inv.id IS NULL THEN RETURN NULL; END IF;");
      return s.slice(at, s.indexOf("$$;", at));
    };
    expect(tail(now)).toBe(tail(before));
    for (const keep of [
      "This email has a pending invitation. Open the link in that invitation email to join.",
      "--   was: split_part(_email, '@', 1), true);",
      "AND lower(email) = lower(_email)",
      "REVOKE ALL ON FUNCTION public.accept_org_invite_for_current_user(text) FROM PUBLIC, anon;",
    ]) {
      expect(now).toContain(keep);
    }
  });

  it("matches without a token only through a staff row in the inviting business", () => {
    const noToken = fnBody(sql).split("ELSE")[1].split("IF _inv.id IS NULL AND EXISTS")[0];
    expect(noToken).toMatch(
      /AND EXISTS \(SELECT 1 FROM public\.staff s\s*WHERE s\.user_id = _uid\s*AND s\.organization_id = i\.organization_id\)/,
    );
    expect(noToken).not.toMatch(/_created/);
  });

  it("its rollback puts 20261118030000's function back", () => {
    const down = readFileSync(join(ROOT, `supabase/rollback/${VERSION}_${NAME}.down.sql`), "utf8");
    expect(fnBody(down)).toBe(fnBody(readFileSync(PREVIOUS, "utf8")));
  });
});

const DB_URL =
  process.env.WEBHOOKS_PROOF_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54422/postgres";

function findPsql(): string | null {
  for (const p of [
    "psql",
    "/opt/homebrew/opt/libpq/bin/psql",
    "/opt/homebrew/opt/postgresql@17/bin/psql",
  ]) {
    if (spawnSync(p, ["--version"], { encoding: "utf8" }).status === 0) return p;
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
  console.warn(`\n  SKIPPED: the ${NAME} proof did NOT run (no database at ${DB_URL}).\n`);
}

describe.skipIf(!reachable)("the invitation-link migration, in a real database", () => {
  it("shows the earlier rule, then sends a no-link account to the link, accepts its own link, and still lets a teammate back", () => {
    const r = spawnSync(psql!, [DB_URL, "-X", "-f", PROOF], { encoding: "utf8", timeout: 300_000 });
    const out = `${r.stdout}\n${r.stderr}`;
    expect(r.status, out).toBe(0);
    expect(out).not.toMatch(/PROOF FAILED|PROOF INCONCLUSIVE/);
    expect(out).toMatch(/ALL INVITATION LINK PROOFS PASSED/);
  });
});
