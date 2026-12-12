import { ACCOUNT_LOCKED_MESSAGE } from "@/lib/account-lock";
import { isPlanUpgradeRequiredError } from "@/lib/entitlements";

/** An error whose message is a sentence we wrote for the screen. */
export class ScreenError extends Error {
  name = "ScreenError";
}

/** authz.server's ACCESS_TURNED_OFF, which the browser cannot import. */
const ACCESS_TURNED_OFF =
  "Your access to this business has been turned off. Ask the owner to reactivate you.";

/** The message the error boundary may show: a ScreenError's, or one of the
 *  server's own refusals, which arrive as a plain Error. Null for anything
 *  else, which is for the log and not the screen (#1320). */
export function screenSentence(error: unknown): string | null {
  if (!(error instanceof Error) || !error.message) return null;
  if (error instanceof ScreenError || isPlanUpgradeRequiredError(error)) return error.message;
  const { message } = error;
  return message === ACCOUNT_LOCKED_MESSAGE || message === ACCESS_TURNED_OFF ? message : null;
}
