// On 2026-11-29 the restore drill was refused: production's auth tables had
// two columns from auth v2.199.0, and the newest Supabase CLI still started
// v2.198.0. data.sql names every column, even of an empty table. The night
// before, no backup was made at all: looking up the CLI's `latest` without a
// token hit GitHub's rate limit.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
};
const jobs = (p: string) => (load(read(p)) as { jobs: Record<string, { steps: Step[] }> }).jobs;

const backup = jobs(".github/workflows/backup.yml");
const weekly = jobs(".github/workflows/restore-drill.yml");

describe("the CLI lookup is authenticated", () => {
  it.each([
    ["backup", backup.backup],
    ["Sunday drill", backup["restore-drill"]],
    ["Wednesday drill", weekly.drill],
  ])("%s", (_, job) => {
    const setup = job.steps.find((s) => s.uses?.startsWith("supabase/setup-cli@"));
    expect(setup?.with?.["github-token"]).toBe("${{ github.token }}");
  });
});

describe("both drills ask for the newest released auth", () => {
  it.each([
    ["Sunday drill", backup["restore-drill"], "scripts/backup/drill.sh"],
    ["Wednesday drill", weekly.drill, "scripts/restore-drill.sh"],
  ])("%s", (_, job, script) => {
    const lookup = job.steps.findIndex((s) => s.run?.includes("repos/supabase/auth/releases/latest"));
    const drill = job.steps.findIndex((s) => s.run?.includes(script));
    expect(lookup).toBeGreaterThanOrEqual(0);
    expect(lookup).toBeLessThan(drill);
    expect(job.steps[lookup].run).toContain('DRILL_AUTH_VERSION=$version" >> "$GITHUB_ENV"');
    // The lookup is handed no secret.
    expect(job.steps[lookup].env).toEqual({ GH_TOKEN: "${{ github.token }}" });
  });
});

describe("drill.sh applies it", () => {
  const sh = read("scripts/backup/drill.sh");

  it("pins after init and before start, then checks what Docker is running", () => {
    const order = [
      "supabase init --force",
      "supabase/.temp/gotrue-version",
      'if ! start_stack',
      "docker inspect",
      '"$here/restore.sh"',
    ].map((needle) => sh.lastIndexOf(needle));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it.each(["latest", "2.199.0", "v2.199.0; id", "v2.199.0-rc.1", "../v2.199.0"])(
    "refuses %s before touching the archive",
    (bad) => {
      const r = spawnSync("bash", [join(ROOT, "scripts/backup/drill.sh"), "/nonexistent.gpg"], {
        env: { PATH: process.env.PATH, DRILL_AUTH_VERSION: bad },
        encoding: "utf8",
      });
      expect(r.status).toBe(1);
      expect(r.stdout).toContain("DRILL_AUTH_VERSION must look like");
    },
  );
});
