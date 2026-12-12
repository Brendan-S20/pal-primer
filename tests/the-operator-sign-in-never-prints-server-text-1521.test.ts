// /admin put the auth server's and the database's own text on the page (#1521).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { signInFailureMessage } from "@/lib/sign-in-handoff";

const src = readFileSync(new URL("../src/routes/admin.tsx", import.meta.url), "utf8");

describe("/admin operator sign-in failures", () => {
  it("never sets an error from a raw .message", () => {
    expect(src).not.toMatch(/setError\([^)]*\.message/);
    expect(src).toContain("signInFailureMessage(signInErr)");
  });
  it("words no answer and gateway noise in plain sentences", () => {
    expect(signInFailureMessage(new TypeError("Failed to fetch"))).toMatch(/couldn't reach/i);
    expect(signInFailureMessage({ message: "{}", status: 502 })).not.toContain("{}");
  });
  it("keeps a wrong password in the server's own sentence", () => {
    expect(signInFailureMessage({ message: "Invalid login credentials", status: 400 })).toBe(
      "Invalid login credentials",
    );
  });
});
