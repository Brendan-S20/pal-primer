import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { COULDNT_REACH, readableError } from "@/lib/readable-error";
import i18n from "@/lib/i18n";

/**
 * #1393. On the public quote page, an Accept or Decline that got no answer
 * showed the browser's "Failed to fetch" / "Load failed", and the refetch that
 * followed failed too, so the page swapped the quote (and the typed signature)
 * for "This quote could not be loaded".
 */

const src = readFileSync(resolve(__dirname, "../src/routes/q.$token.tsx"), "utf8");

describe("public quote page, a tap that gets no answer", () => {
  it("words the error through readableError, never e.message", () => {
    expect(src).not.toMatch(/setError\(\s*\(e as Error\)\.message\s*\)/);
    expect(src).toContain('setError(readableError(e, i18n.t("common.notSaved")))');
  });

  it("shows the could-not-load screen only when there is no quote in hand", () => {
    expect(src).toContain("if (q.isError && !q.data)");
    expect(src).not.toMatch(/if \(q\.isError\) \{/);
  });

  it("maps the browsers' no-answer words to the existing line", () => {
    const fallback = i18n.t("common.notSaved");
    expect(readableError(new TypeError("Failed to fetch"), fallback)).toBe(COULDNT_REACH);
    expect(readableError(new TypeError("Load failed"), fallback)).toBe(COULDNT_REACH);
  });

  it("keeps a refusal in words as written", () => {
    const msg = "This quote has expired. Please contact the business for a new one.";
    expect(readableError(new Error(msg), "x")).toBe(msg);
  });
});
