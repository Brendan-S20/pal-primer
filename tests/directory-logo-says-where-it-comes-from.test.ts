import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// Brendan, 2026-12-07: the logo part of Settings → Directory listing was
// confusing. The listing has no logo of its own; it uses Client portal's.
describe("Settings → Directory listing → Show my logo", () => {
  const src = readFileSync("src/routes/_authenticated/settings.directory.tsx", "utf8");
  it("says where the logo comes from and links there", () => {
    expect(src).toMatch(/Uses your logo from /);
    expect(src).toMatch(/Change it there\./);
    expect(src).toMatch(/<Link to="\/settings\/client-portal"[^>]*>\s*Client portal → Branding/);
  });
  it("ties the explanation to the checkbox", () => {
    expect(src).toMatch(/aria-describedby="dir-logo-source"/);
    expect(src).toMatch(/id="dir-logo-source"/);
  });
  it("drops the old bracketed hint", () => {
    expect(src).not.toMatch(/add one in Client portal settings first/);
  });
});
