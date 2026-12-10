import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Get started let a business name, a name, a phone or an email run past what
// registerAccount accepts, so the last step showed the validator's raw JSON.
// Setup after sign-in showed "Failed to fetch" for a request with no answer.
const read = (p: string) => readFileSync(p, "utf8");
const input = (src: string, id: string) =>
  src.slice(src.indexOf(`id="${id}"`)).split("/>")[0];

describe("Get started inputs stop at the server's limits", () => {
  const gs = read("src/routes/get-started.tsx");
  it.each([
    ["gs-email", "255"],
    ["gs-org", "120"],
    ["gs-name", "120"],
    ["gs-promo", "40"],
  ])("%s is capped at %s", (id, n) => {
    expect(input(gs, id)).toContain(`maxLength={${n}}`);
  });
  it("the phone box is capped at 40", () => {
    expect(input(read("src/components/SmsOptInFields.tsx"), "gs-phone")).toContain(
      "maxLength={40}",
    );
  });
});

describe("setup after sign-in words a request with no answer", () => {
  it.each(["src/routes/auth.tsx", "src/routes/no-workspace.tsx"])("%s", (f) => {
    expect(read(f)).toMatch(/setError\(signupFailureText\(err\)\)/);
  });
});
