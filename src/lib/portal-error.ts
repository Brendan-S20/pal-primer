// What a portal customer reads when a portal server call fails (#1348).
//
// A Supabase/Postgres error's text is for the log, not for a customer. Every
// portal path that used to `throw new Error(error.message)` throws this
// sentence instead and writes the real error to the server log.

import { errorTag } from "@/lib/error-tag";

export const PORTAL_FALLBACK_MESSAGE =
  "We couldn't finish that. Try again in a minute, or reply to any of our texts or emails.";

type DbErrorLike = { message?: string } | null | undefined;

/** The Error to throw for a database failure. Only its code goes to the log:
 *  a database message can quote the address a portal read filtered on. */
export function portalFailure(error: DbErrorLike): Error {
  console.error("portal database error", errorTag(error));
  return new Error(PORTAL_FALLBACK_MESSAGE);
}

/** For RPCs whose refusals the product words itself: a mapped sentence is
 *  kept; anything the mapper passes through unchanged is database text and
 *  becomes the fallback. */
export function portalRefusal(error: DbErrorLike, map: (raw: string) => string): Error {
  const raw = error?.message ?? "";
  const mapped = map(raw);
  if (mapped !== raw) return new Error(mapped);
  return portalFailure(error);
}

/** For a shared helper that throws the database text itself (such as
 *  fetchAllPages, which staff code also uses): the customer gets the
 *  sentence, the log gets the real error. */
export async function portalRead<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (error) {
    throw portalFailure(error as DbErrorLike);
  }
}

/** The office's sentence for a save the database refused (en.ts
 *  "That didn't save. Try again in a minute."). */
export const NOT_SAVED_MESSAGE = "That didn't save. Try again in a minute.";

/** The sentence for a read that failed (en.ts common.notLoaded). */
export const NOT_LOADED_MESSAGE = "This page didn't load. Check your connection and try again.";

/** For a read the database refused: its text goes to the log, and the screen
 *  gets NOT_LOADED_MESSAGE (#1357). */
export function loadFailed(error: unknown, where: string): Error {
  const message = (error as { message?: unknown } | null)?.message;
  console.error(`${where}: read failed`, errorTag(error), message);
  return new Error(NOT_LOADED_MESSAGE);
}

/** A read in a helper the office shares with portal or public pages, or one
 *  whose message is collected and shown as it is: a sentence of ours is kept,
 *  anything else becomes NOT_LOADED_MESSAGE. Only the code is logged. */
export function pageReadRefused(error: unknown, where: string): Error {
  const message = (error as { message?: unknown } | null)?.message;
  // "Not authorized" is ours too, though it ends without a full stop.
  if (
    typeof message === "string" &&
    (message === "Not authorized" || isOwnDatabaseSentence(message))
  )
    return new Error(message.trim());
  console.error(`${where}: read refused`, errorTag(error));
  return new Error(NOT_LOADED_MESSAGE);
}

/** A save in a helper the office and the portal share, refused by the
 *  database. Its message is NOT_SAVED_MESSAGE, which the office shows as it
 *  is; a portal caller passes it through `forPortal`, which makes it the
 *  portal's own fallback. The database's text goes nowhere: only its code is
 *  logged. */
export class SaveNotFinished extends Error {
  name = "SaveNotFinished";
}

/** Postgres's and PostgREST's own wording: a constraint, a policy, a column,
 *  a type. Never a sentence the product wrote. */
const DATABASE_TEXT =
  /violates|duplicate key|null value in column|permission denied|row-level security|invalid input syntax|does not exist|value too long|out of range|syntax error|could not find|schema cache|JSON object requested|PGRST/i;
/** A sentence of ours raised by a database trigger ("Choose a dog belonging
 *  to this client."), or a refusal code of ours ("service_not_offered"). */
const OWN_SENTENCE = /^[A-Z][^"]*[.!?]$/;
const OWN_CODE = /^[a-z]+(?:_[a-z]+)+$/;

/** True when the database's message is ours to show: a trigger's own
 *  sentence or refusal code, not Postgres's text. */
export function isOwnDatabaseSentence(message: string | null | undefined): boolean {
  const m = (message ?? "").trim().replace(/^(?:ERROR:\s*)?P0001:\s*/i, "");
  if (!m || DATABASE_TEXT.test(m)) return false;
  return OWN_SENTENCE.test(m) || OWN_CODE.test(m);
}

/** A trigger's own sentence is kept as it is (the office and the portal both
 *  show it); anything else becomes SaveNotFinished. Only the code is logged. */
export function saveNotFinished(where: string, error: DbErrorLike): Error {
  console.error(where, errorTag(error));
  const message = error?.message;
  if (message && isOwnDatabaseSentence(message)) return new Error(message.trim());
  return new SaveNotFinished(NOT_SAVED_MESSAGE);
}

/** What a portal caller rethrows: a shared helper's refused save becomes
 *  PORTAL_FALLBACK_MESSAGE; anything else (a sentence the product says on
 *  purpose) is kept as it is. */
export function forPortal(e: unknown): unknown {
  return e instanceof SaveNotFinished ? new Error(PORTAL_FALLBACK_MESSAGE) : e;
}
