// Settings → Signup & quote form says what the public form shows when
// Branding has no logo or color (#1238). #1245 moved the logo and color to
// Branding and left one line, "Logo and colors: Branding", which did not say
// what a business with nothing in Branding gets. The line under it now does,
// and this checks it against what the public form actually does.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(p, "utf8").replace(/\s+/g, " ");

describe("Settings → Signup & quote form → logo and colors", () => {
  const page = read("src/routes/_authenticated/settings.online-signup.tsx");

  it("still points at Branding", () => {
    expect(page).toMatch(/Logo and colors:\{" "\} <Link to="\/settings\/branding"/);
  });

  it("says what shows when Branding has none", () => {
    expect(page).toContain(
      "With no logo or color in Branding, the form shows your business name without a logo, in HoundStack's default color.",
    );
  });

  it("picks the line by which old form values are saved (#1245 moved them to Branding)", () => {
    // Both saved: the form keeps both.
    expect(page).toContain(
      "With no logo or color in Branding, the form keeps the logo and color you saved on it before.",
    );
    // Logo only: old logo, default color.
    expect(page).toContain(
      "With no logo or color in Branding, the form shows the logo you saved on it before, in HoundStack's default color.",
    );
    // Color only: no logo, old color.
    expect(page).toContain(
      "With no logo or color in Branding, the form shows your business name without a logo, in the color you saved on it before.",
    );
    // The branches test the two values separately, in this order.
    expect(page).toMatch(
      /initial\.logoUrl && initial\.brandColor \? "With no logo or color in Branding, the form keeps[^"]*" : initial\.logoUrl \? "[^"]*the logo you saved on it before, in HoundStack's default color\." : initial\.brandColor \? "[^"]*in the color you saved on it before\." : "[^"]*in HoundStack's default color\."/,
    );
  });

  it("matches what the public form does", () => {
    const fn = read("src/lib/signup.functions.ts");
    expect(fn).toMatch(
      /logoUrl: \(\(org\?\.logo_url as string \| null\) \|\| form\.logoUrl \|\| null\)/,
    );
    expect(fn).toMatch(
      /brandColor: \(\(org\?\.brand_color as string \| null\) \|\| form\.brandColor \|\| null\)/,
    );
    const shell = read("src/components/marketing/TenantSignupShell.tsx");
    expect(shell).toContain('const accent = brandColor || "var(--primary)";');
    expect(shell).toMatch(/\{logoUrl \? \( <img/);
    expect(shell).toMatch(/\{orgName \? \( <span[^>]*style=\{\{ color: accent \}\}/);
  });
});
