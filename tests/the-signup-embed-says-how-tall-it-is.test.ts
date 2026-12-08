// The signup form sits in an iframe on a business's own site. Its height was
// fixed by the parent page, so the payment step (about 1,000px taller than the
// first screen once the card form opens) was cut off. The shell now tells the
// parent its height; the parent's frame follows.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const shell = readFileSync(
  join(import.meta.dirname, "../src/components/marketing/TenantSignupShell.tsx"),
  "utf8",
);

describe("the signup embed says how tall it is", () => {
  it("posts its height to the parent, and only when framed", () => {
    expect(shell).toMatch(/window\.self !== window\.top/);
    expect(shell).toMatch(/if \(!framed \|\|/);
    expect(shell).toMatch(/window\.parent\.postMessage\(\{ type: EMBED_HEIGHT_MESSAGE, height \}, "\*"\)/);
    expect(shell).toContain('"houndstack:embed-height"');
  });

  it("measures to the footer, so the number can shrink on the short success page", () => {
    expect(shell).toMatch(/footer\.getBoundingClientRect\(\)\.bottom \+ window\.scrollY/);
    expect(shell).toMatch(/<footer ref=\{footerRef\}/);
    expect(shell).not.toMatch(/documentElement\.scrollHeight/);
  });

  it("both signup pages wear the shell, so both report", () => {
    for (const f of ["signup.$slug.tsx", "signup.success.tsx"]) {
      const src = readFileSync(join(import.meta.dirname, "../src/routes", f), "utf8");
      expect(src, f).toContain("<TenantSignupShell");
    }
  });
});
