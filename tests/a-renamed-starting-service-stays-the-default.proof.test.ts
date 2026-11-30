import { describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

vi.setConfig({ testTimeout: 300_000 });

const proof = resolve("tests/sql/a-renamed-starting-service-stays-the-default.proof.sql");
const ciProof = resolve(
  "supabase/proofs/20261128120000-a-renamed-starting-service-stays-the-default.sql",
);

it("runs the same proof through the database job", () => {
  const include = readFileSync(ciProof, "utf8").match(/^\\ir\s+(\S+)$/m);
  expect(include).not.toBeNull();
  expect(resolve(dirname(ciProof), include![1])).toBe(proof);
});

const db =
  process.env.STARTER_PROOF_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54422/postgres";
const psql = process.env.PSQL ?? "psql";
const available =
  spawnSync(psql, [db, "-XAtc", "select 1"], { encoding: "utf8", timeout: 5000 }).stdout?.trim() ===
  "1";

describe.skipIf(!available)("a renamed starting service stays the default (Postgres)", () => {
  it("backfills without an edit, survives a rename, and the API cannot move the flag", () => {
    // The proof's own \ir runs the migration; no -v migration is passed.
    const result = spawnSync(psql, [db, "-X", "-f", proof], { encoding: "utf8", timeout: 300000 });
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toContain("ok: #1030 a renamed starting service stays the default");
  });
});
