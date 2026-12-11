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
