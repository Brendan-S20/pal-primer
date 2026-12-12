import { describe, expect, it } from "vitest";
import { signupFailureText } from "@/lib/finish-signup";

// #1303: a rejected entry (too long, or an address the server refuses) came
// back as the validator's raw JSON and was shown under the last button.
describe("signupFailureText with a rejected entry", () => {
  const raw = JSON.stringify([{ code: "too_big", maximum: 120, path: ["orgName"] }]);
  it("hides validator JSON behind the existing line", () => {
    expect(signupFailureText(new Error(raw))).toBe("Something went wrong. Try again.");
    expect(signupFailureText(new Error(`  ${raw}`))).not.toContain("too_big");
    expect(signupFailureText(new Error('{"message":"x"}'))).toBe(
      "Something went wrong. Try again.",
    );
  });
  it("keeps a real server sentence", () => {
    expect(signupFailureText(new Error("That email is already in use."))).toBe(
      "That email is already in use.",
    );
  });
});
