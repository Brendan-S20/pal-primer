// #807 follow-up (Product should-fix on #810). A leaked-password (HIBP)
// refusal can only come from the auth server: whether a password is in a
// breach corpus is known to nobody else. Production has the check on.
//
// Sign-up takes no password, so that refusal now reaches a person where they
// choose one: /reset-password, through supabase-js's updateUser. The stub has
// to answer the way the auth server answers, with the RAW GoTrue error ("Password
// is known to be weak..."), and the app adds its own prefix on the way to the
// screen. A stub that already carries the prefix skips the step that adds it.
// The form itself is in tests/a-weak-password-was-only-named-at-the-end.test.tsx.

import { describe, expect, it } from "vitest";
import {
  PASSWORD_REJECTED_PREFIX,
  isPasswordRejection,
  passwordRejectionMessage,
} from "@/lib/password-policy";
import { describeUpdatePasswordError } from "@/lib/password-recovery";

const HIBP = "Password is known to be weak and easy to guess, please choose a different one.";

/** What supabase-js gives signUp's caller when GoTrue refuses a password
 *  on its leaked-password check: an AuthWeakPasswordError built from the
 *  422 body `{"code":422,"error_code":"weak_password","msg":"…",
 *  "weak_password":{"reasons":["pwned"]}}`. */
function goTrueWeakPassword() {
  return Object.assign(new Error(HIBP), {
    name: "AuthWeakPasswordError",
    __isAuthError: true,
    status: 422,
    code: "weak_password",
    reasons: ["pwned"],
  });
}

describe("the password form, given the auth server's raw weak_password refusal", () => {
  it("says it with the prefix, keeping the server's own reason", () => {
    expect(describeUpdatePasswordError(goTrueWeakPassword())).toEqual({
      message: `${PASSWORD_REJECTED_PREFIX} ${HIBP}`,
      linkDead: false,
    });
  });
});

describe("the browser recognises both shapes of the same refusal", () => {
  it.each([
    ["GoTrue's error object", goTrueWeakPassword()],
    ["GoTrue's text alone, as a server function's error carries it", new Error(HIBP)],
    [
      "the 422 body's error_code, without the class name",
      { code: "weak_password", message: HIBP, status: 422 },
    ],
    ["registerAccount's prefixed re-throw", new Error(passwordRejectionMessage(HIBP))],
  ])("%s", (_label, err) => {
    expect(isPasswordRejection(err)).toBe(true);
  });
});
