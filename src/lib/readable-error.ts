import { isValidationIssues } from "@/lib/monitoring/policy";
import { READ_NOT_LOADED, WRITE_NOT_SAVED } from "@/lib/error-tag";

// The browser's words for "no answer came back" (Chrome, Safari, Firefox,
// undici). They say nothing a person can act on, so the screen words it itself.
export const NO_ANSWER =
  /failed to fetch|load failed|networkerror|network request failed|fetch failed|typeerror\b.*\bfetch/i;

/** The one sentence every screen shows when no answer came back. */
export const COULDNT_REACH = "We couldn't reach HoundStack. Check your connection and try again.";

/**
 * The text a toast shows for a failed server call.
 *
 * A server function whose input fails its validator throws the issue list as
 * JSON, and a toast of `e.message` then shows a person brackets and field
 * paths (#608: every grooming skip reason did this). That message is for a
 * developer, so it becomes `fallback`, which the caller writes in the user's
 * language. The browser's own "Failed to fetch" becomes COULDNT_REACH. Any
 * other message is the product saying no in words, and is shown as it is,
 * except WRITE_NOT_SAVED: a write the database refused, whose own text was
 * kept off the screen, so it becomes `fallback` too. READ_NOT_LOADED is the
 * same thing for a read.
 */
export function readableError(err: unknown, fallback: string): string {
  const message = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  if (
    !message.trim() ||
    isValidationIssues(message.trim()) ||
    message.includes(WRITE_NOT_SAVED) ||
    message.includes(READ_NOT_LOADED)
  )
    return fallback;
  if (NO_ANSWER.test(message)) return COULDNT_REACH;
  return message;
}
