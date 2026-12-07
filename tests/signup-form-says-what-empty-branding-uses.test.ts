import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// Brendan, 2026-12-07: the Signup form's logo and color note should name what
// the form uses when they are left empty.
describe("Settings → Signup & quote form → logo and color", () => {
  const src = readFileSync("src/routes/_authenticated/settings.online-signup.tsx", "utf8").replace(/\s+/g, " ");
  it("names the fallback and links to it", () => {
    expect(src).toMatch(/Left empty, the form uses your logo and brand color from/);
    expect(src).toMatch(/<Link to="\/settings\/client-portal"[^>]*> Client portal → Branding <\/Link>/);
  });
  it("says what shows when Client portal has none either", () => {
    expect(src).toMatch(/business name without a logo, in HoundStack's default color/);
  });
  it("matches what the public form does", () => {
    const fn = readFileSync("src/lib/signup.functions.ts", "utf8");
    expect(fn).toMatch(/form\.logoUrl \?\? \(org\?\.logo_url/);
    expect(fn).toMatch(/form\.brandColor \?\? \(org\?\.brand_color/);
    const shell = readFileSync("src/components/marketing/TenantSignupShell.tsx", "utf8");
    expect(shell).toMatch(/brandColor \|\| "var\(--primary\)"/);
  });
});
