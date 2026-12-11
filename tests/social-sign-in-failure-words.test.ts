import { describe, expect, it } from "vitest";
import { socialSignInFailureMessage } from "@/lib/sign-in-handoff";
import { COULDNT_REACH } from "@/lib/readable-error";

describe("socialSignInFailureMessage (#1293)", () => {
  it("words no answer as the shared sentence", () => {
    expect(socialSignInFailureMessage(new TypeError("Failed to fetch"), "Google")).toBe(
      COULDNT_REACH,
    );
  });
  it("hides a gateway error and JSON/empty bodies", () => {
    expect(socialSignInFailureMessage({ message: "upstream timeout", status: 502 }, "Apple")).toBe(
      "Apple sign-in failed",
    );
    expect(socialSignInFailureMessage({ message: "{}" }, "Apple")).toBe("Apple sign-in failed");
    expect(socialSignInFailureMessage({ message: '{"msg":"boom"}' }, "Facebook")).toBe(
      "Facebook sign-in failed",
    );
    expect(socialSignInFailureMessage(null, "Google")).toBe("Google sign-in failed");
  });
  it("keeps a real sentence", () => {
    expect(socialSignInFailureMessage(new Error("Access was denied."), "Google")).toBe(
      "Access was denied.",
    );
  });
});
