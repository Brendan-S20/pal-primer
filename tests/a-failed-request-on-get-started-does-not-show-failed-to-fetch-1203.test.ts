import { describe, expect, it } from "vitest";
import { signupErrorMessage, signupFailureText } from "@/lib/finish-signup";

// Get started showed the browser's own "Failed to fetch" when the request
// never got an answer (invite join form and the sign-up button).
const progress = { registered: false } as never;
const registered = { registered: true } as never;

describe("what Get started says when the request gets no answer", () => {
  for (const raw of [
    "Failed to fetch",
    "Load failed",
    "NetworkError when attempting to fetch resource.",
  ]) {
    it(`replaces "${raw}" with a sentence that says what to do`, () => {
      const text = signupFailureText(new TypeError(raw));
      expect(text).toMatch(/couldn't reach HoundStack/);
      expect(text).not.toMatch(/failed to fetch|load failed|networkerror/i);
      expect(signupErrorMessage(new TypeError(raw), progress)).toBe(text);
      expect(signupErrorMessage(new TypeError(raw), registered)).not.toMatch(/failed to fetch/i);
    });
  }
  it("keeps a real message from the server", () => {
    expect(signupFailureText(new Error("That email already has an account."))).toBe(
      "That email already has an account.",
    );
  });
  it("falls back for a thrown non-error or empty message", () => {
    expect(signupFailureText("boom")).toBe("Something went wrong. Try again.");
    expect(signupFailureText(new Error(""))).toBe("Something went wrong. Try again.");
  });
});
