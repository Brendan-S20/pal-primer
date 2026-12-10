/**
 * CI load: main pushes queue instead of stacking, and a PR that only adds or
 * edits browser specs runs just those specs.
 *
 * The `changes` job's decision script is pulled out of sandboxes.yml and run
 * against a throwaway git repo, so the answers below are the workflow's own.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

function decideScript(): string {
  const yml = read(".github/workflows/sandboxes.yml");
  const at = yml.indexOf("      - id: decide");
  const run = yml.indexOf("        run: |\n", at) + "        run: |\n".length;
  const end = yml.indexOf("\n\n  # Manual", run) > 0 ? yml.length : yml.length;
  const lines: string[] = [];
  for (const l of yml.slice(run, end).split("\n")) {
    if (l.length && !l.startsWith("          ")) break;
    lines.push(l.slice(10));
  }
  return lines.join("\n");
}

function decide(files: { path: string; status?: "A" | "M" | "D" }[], event = "pull_request") {
  const dir = mkdtempSync(join(tmpdir(), "decide-"));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  const put = (p: string, c: string) => {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), c);
  };
  for (const f of files.filter((x) => x.status === "M" || x.status === "D")) put(f.path, "old\n");
  put("README.md", "x\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  const base = git("rev-parse", "HEAD");
  for (const f of files) {
    if (f.status === "D") execFileSync("rm", [join(dir, f.path)]);
    else put(f.path, "new\n");
  }
  git("add", "-A");
  git("commit", "-q", "-m", "head");
  const head = git("rev-parse", "HEAD");
  const out = join(dir, "..", `out-${Date.now()}-${Math.random()}`);
  writeFileSync(out, "");
  execFileSync("bash", ["-c", decideScript()], {
    cwd: dir,
    env: { ...process.env, EVENT: event, DRAFT: "false", BASE: base, HEAD: head, GITHUB_OUTPUT: out },
    encoding: "utf8",
  });
  return Object.fromEntries(
    readFileSync(out, "utf8").trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
}

describe("main pushes queue; PRs still cancel; dispatch is never touched", () => {
  for (const f of [".github/workflows/sandboxes.yml", ".github/workflows/ci.yml"]) {
    it(`${f} groups pushes per ref without cancelling the running one`, () => {
      const yml = read(f);
      expect(yml).toMatch(/github\.event_name == 'pull_request' && github\.ref \|\| github\.event_name == 'push' && format\('main-\{0\}', github\.ref\) \|\| github\.run_id/);
      expect(yml).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
      expect(yml).not.toContain("NEVER main");
    });
  }
});

describe("the changes gate on a spec-only pull request", () => {
  it("(a) one new spec only: spec_only, routed to the job that owns it", () => {
    const r = decide([{ path: "tests/viewports/a-new-thing.spec.ts" }]);
    expect(r).toMatchObject({
      viewports: "true",
      spec_only: "true",
      sweep_specs: "",
      case_specs: "tests/viewports/a-new-thing.spec.ts",
    });
  });
  it("(a2) an Apple-size sweep spec forces the full run, public or signed-in", () => {
    for (const f of ["every-public-page-at-every-width", "every-signed-in-page-at-every-width"]) {
      const r = decide([{ path: `tests/viewports/${f}.spec.ts`, status: "M" }]);
      expect(r).toMatchObject({ viewports: "true", spec_only: "false", sweep_specs: "", case_specs: "" });
    }
  });
  it("(a3) axe and no-EIN specs stay light, in the sweeps job", () => {
    const r = decide([{ path: "tests/viewports/axe-finds-nothing-serious-on-the-main-pages.spec.ts", status: "M" }]);
    expect(r).toMatchObject({ spec_only: "true", case_specs: "" });
    expect(r.sweep_specs).toBe("tests/viewports/axe-finds-nothing-serious-on-the-main-pages.spec.ts");
  });
  it("(b) a spec plus fixtures/stub-backend.ts: full run", () => {
    const r = decide([
      { path: "tests/viewports/a-new-thing.spec.ts" },
      { path: "tests/viewports/fixtures/stub-backend.ts", status: "M" },
    ]);
    expect(r).toMatchObject({ viewports: "true", spec_only: "false", sweep_specs: "", case_specs: "" });
  });
  it("(c) src only: full run", () => {
    const r = decide([{ path: "src/components/x.tsx" }]);
    expect(r).toMatchObject({ viewports: "true", spec_only: "false", sweep_specs: "", case_specs: "" });
  });
  it("a deleted spec, rules.ts and config changes are full runs", () => {
    expect(decide([{ path: "tests/viewports/gone.spec.ts", status: "D" }]).spec_only).toBe("false");
    expect(decide([{ path: "tests/viewports/rules.ts", status: "M" }]).spec_only).toBe("false");
    expect(decide([{ path: "playwright.config.ts", status: "M" }]).spec_only).toBe("false");
  });
  it("push and dispatch always get the full run", () => {
    for (const e of ["push", "workflow_dispatch"]) {
      expect(decide([{ path: "tests/viewports/a-new-thing.spec.ts" }], e).spec_only).toBe("false");
    }
  });
});

describe("the browser jobs keep their names and never skip silently", () => {
  const yml = read(".github/workflows/sandboxes.yml");
  it("keeps the merge-gate job names", () => {
    expect(yml).toContain("name: Four real widths in a real browser");
    expect(yml).toContain("name: The one-off cases in a real browser");
  });
  it("each job either runs its changed specs or says it has none", () => {
    for (const k of ["sweep_specs", "case_specs"]) {
      expect(yml).toContain(`needs.changes.outputs.spec_only == 'true' && needs.changes.outputs.${k} != ''`);
      expect(yml).toContain(`needs.changes.outputs.spec_only == 'true' && needs.changes.outputs.${k} == ''`);
    }
    expect(yml).toContain("no spec was run here on purpose");
  });
});
