/**
 * The sign-in email and password and the sign-up email carry autocomplete
 * hints (#1146). Without them a password manager has to guess which box is the
 * username, and on sign-in (email on one screen, password on the next) it
 * could not reliably offer or save the login.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function inputTag(file: string, id: string): string {
  const src = readFileSync(file, "utf8");
  const at = src.indexOf(`id="${id}"`);
  expect(at, `${id} in ${file}`).toBeGreaterThan(-1);
  const start = src.lastIndexOf("<Input", at);
  return src.slice(start, src.indexOf("/>", at));
}

describe("auth field autocomplete (#1146)", () => {
  it.each([
    ["src/routes/auth.tsx", "si-email", "username"],
    ["src/routes/auth.tsx", "si-pw", "current-password"],
    ["src/routes/get-started.tsx", "gs-email", "email"],
  ])("%s #%s uses autoComplete=%s", (file, id, value) => {
    expect(inputTag(file, id)).toContain(`autoComplete="${value}"`);
  });
});
