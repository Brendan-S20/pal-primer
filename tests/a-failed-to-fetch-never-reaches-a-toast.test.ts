// Network failures showed the browser's own words ("Failed to fetch", "Load
// failed") in toasts and on the social sign-in buttons (#1293). Every one now
// reads as the one sentence signup already used.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { COULDNT_REACH, readableError } from "@/lib/readable-error";
import { signupFailureText } from "@/lib/finish-signup";

describe("readableError on network failures", () => {
  it.each([
    "Failed to fetch",
    "Load failed",
    "NetworkError when attempting to fetch resource.",
    "TypeError: Failed to fetch",
    "TypeError: fetch failed",
  ])("maps %s to the plain sentence", (m) => {
    expect(readableError(new TypeError(m), "fallback")).toBe(COULDNT_REACH);
    expect(readableError(m, "fallback")).toBe(COULDNT_REACH);
  });
  it("is the sentence signup already shows", () => {
    expect(COULDNT_REACH).toBe(signupFailureText(new Error("Failed to fetch")));
  });
  it("keeps server refusals in words and the old fallbacks", () => {
    expect(readableError(new Error("That email already has an account."), "f")).toBe(
      "That email already has an account.",
    );
    expect(readableError(new Error(""), "f")).toBe("f");
    expect(readableError(new Error('[{"code":"invalid_type","message":"Required"}]'), "f")).toBe(
      "f",
    );
  });
});

describe("social sign-in buttons (#1293)", () => {
  const src = readFileSync(new URL("../src/routes/auth.tsx", import.meta.url), "utf8");
  it("never shows a raw error message", () => {
    expect(src).not.toMatch(/err instanceof Error \? err\.message : `\$\{label\} sign-in failed`/);
    expect(src).not.toMatch(/oauthErr\.message \?\? `/);
    expect(src.match(/socialSignInFailureMessage\(/g)?.length).toBeGreaterThanOrEqual(3);
  });
});
