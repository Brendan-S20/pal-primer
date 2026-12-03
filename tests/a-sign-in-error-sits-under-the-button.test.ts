import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// #1148: the sign-in error was drawn after the whole card, under the
// Google/Apple/Facebook buttons, ~315px below Sign in and off-screen on a
// 375x667 phone. It belongs inside the card, right after the form.
const src = readFileSync("src/routes/auth.tsx", "utf8");

describe("sign-in error placement (#1148)", () => {
  it("renders the alert once", () => {
    expect(src.match(/\{alert && \(/g)).toHaveLength(1);
  });

  it("puts the alert above the 'or continue with' buttons, not after the card", () => {
    const alertAt = src.indexOf("{alert && (");
    const oauthAt = src.indexOf("or continue with");
    expect(alertAt).toBeGreaterThan(-1);
    expect(oauthAt).toBeGreaterThan(-1);
    expect(alertAt).toBeLessThan(oauthAt);
  });
});
