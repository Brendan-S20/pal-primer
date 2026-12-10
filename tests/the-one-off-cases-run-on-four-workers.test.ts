import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The "one-off cases" browser step ran 1561 tests on Playwright's default of
 * 2 workers, about 52 minutes (Sandboxes run 48547902214), on a 4-core runner
 * at a load of about 1.5. It now asks for 4 through SWEEP_WORKERS. This pins
 * the three halves so none can drift alone: the step sets it, the config reads
 * it, and no other step sets it.
 */
const root = join(import.meta.dirname, "..");
const workflow = readFileSync(join(root, ".github/workflows/sandboxes.yml"), "utf8");
const config = readFileSync(join(root, "playwright.config.ts"), "utf8");

describe("the one-off cases worker count", () => {
  it("sets SWEEP_WORKERS to 4 on the step that runs test:viewports:cases", () => {
    const step = workflow.match(
      /- name: Measure the one-off cases\n([\s\S]*?)\n\s*run: npm run test:viewports:cases\n/,
    );
    expect(step, "the one-off cases step moved or was renamed").not.toBeNull();
    expect(step![1]).toMatch(/env:\s*\n\s*SWEEP_WORKERS: "4"/);
  });

  it("sets SWEEP_WORKERS nowhere else", () => {
    const uses = workflow.match(/^\s*SWEEP_WORKERS:/gm) ?? [];
    expect(uses).toHaveLength(1);
  });

  it("reads it in the Playwright config, accepting only a positive integer", () => {
    expect(config).toContain("process.env.SWEEP_WORKERS");
    expect(config).toMatch(/\[1-9\]\[0-9\]\?/);
    expect(config).toMatch(/:\s*undefined,/);
  });

  it("leaves retries at 0 and the per-test timeout at 90s", () => {
    expect(config).toMatch(/retries: 0,/);
    expect(config).toMatch(/timeout: 90_000,/);
  });
});
