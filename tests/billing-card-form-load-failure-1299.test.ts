// #1299: the add-card form printed the setup-intent error's own text in place
// of the form, with no way to ask again. It now says the form could not load
// (the existing "Couldn't load …" line) and offers Retry.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const src = readFileSync("src/routes/_authenticated/settings.billing.tsx", "utf8");
const start = src.indexOf("function OrgCardSetup(");
const end = src.indexOf("function OrgCardSetupInner(");
const setup = src.slice(start, end);

describe("OrgCardSetup when the setup intent fails (#1299)", () => {
  it("found the component", () => {
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
  });

  it("never prints the error's own text", () => {
    expect(setup).not.toMatch(/\(q\.error as Error\)\.message/);
    expect(setup).not.toMatch(/q\.error\.message/);
  });

  it("uses LoadError with a Retry that refetches", () => {
    expect(setup).toMatch(/<LoadError[\s\S]*what="the secure card form"[\s\S]*q\.refetch\(\)/);
    expect(setup).toMatch(/retrying=\{q\.isFetching\}/);
  });
});
