// The sentences the user directory (Platform > Users) shows when an account
// action fails. The auth service's and the email provider's own text goes to
// the log, by code or status only (errorTag), and never reaches the screen:
// no raw codes, table names or provider bodies. Brendan approved this
// approach on Dec 11 (#1479).
import { errorTag } from "@/lib/error-tag";

export const USER_MESSAGES = {
  resetNotSent: "The password reset email could not be sent. Try again.",
  emailNotChanged: "That email could not be changed. Try again.",
  emailInUse: "That email is already in use.",
  phoneNotChanged: "That phone number could not be changed. Try again.",
  phoneInUse: "That phone number is already in use.",
  phoneNotValid: "That phone number is not valid.",
  mfaNotRemoved: "Two-step sign-in could not be removed. Try again.",
  accountNotOpened: "That account could not be opened. Try again.",
  pageNotLoaded: "This page could not load. Try again.",
} as const;

const code = (e: unknown): string => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === "string" ? c : "";
};

/** Logs the failure by code or status only and returns the sentence to throw. */
export function userActionFailed(where: string, error: unknown, sentence: string): Error {
  console.error(`${where}: failed`, errorTag(error));
  return new Error(sentence);
}

/** An email change the auth service refused: a duplicate says so, all else is generic. */
export function emailChangeFailed(error: unknown): Error {
  const dup = code(error) === "email_exists" || code(error) === "user_already_exists";
  return userActionFailed(
    "updatePlatformUserEmail",
    error,
    dup ? USER_MESSAGES.emailInUse : USER_MESSAGES.emailNotChanged,
  );
}

/** A phone change the auth service refused: only a real refusal is named. */
export function phoneChangeFailed(error: unknown): Error {
  const c = code(error);
  const sentence =
    c === "phone_exists"
      ? USER_MESSAGES.phoneInUse
      : c === "validation_failed" || c === "invalid_phone" || c === "phone_invalid"
        ? USER_MESSAGES.phoneNotValid
        : USER_MESSAGES.phoneNotChanged;
  return userActionFailed("updatePlatformUserPhone", error, sentence);
}
