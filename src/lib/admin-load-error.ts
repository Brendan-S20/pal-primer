/**
 * What a platform admin page says when a load fails (#1478).
 *
 * Brendan approved the approach on Dec 11: an admin page shows one plain
 * sentence per error case, and the database, Supabase or Stripe text goes to
 * the log only, never the screen. No raw codes, no table names.
 *
 * Two halves, so neither one alone has to be right:
 *   - the server function runs its body through `plainOnFailure`, which logs
 *     the real error and throws the sentence instead;
 *   - the page renders the sentence constant, never `error.message`, so a
 *     failure that never reached the server (no network, a crashed worker)
 *     reads the same.
 */

/** The default: a whole page did not load. */
export const PAGE_LOAD_FAILED = "This page could not load. Try again.";
/** A next page of a list did not load; the rows already shown stay. */
export const MORE_LOAD_FAILED = "More entries could not load. Try again.";
/** Cards that load on their own say which card. */
export const ROUTING_HEALTH_LOAD_FAILED = "Routing health could not load. Try again.";
export const TEXTING_LOAD_FAILED = "Texting settings could not load. Try again.";
export const STRIPE_LOAD_FAILED = "Stripe details could not load. Try again.";
export const OWNERLESS_LOAD_FAILED = "Orgs with no active owner could not load. Try again.";
/** Platform health's "send a test error" button, server half. */
export const SERVER_TEST_FAILED = "The server test could not be sent. Try again.";
/** #1481: the platform actions that were showing an RPC's own text. */
export const TIERS_NOT_UPDATED = "Billing tiers could not be updated. Try again.";
export const DELETION_PREVIEW_FAILED = "The deletion preview could not load. Try again.";
export const DELETION_ACCOUNT_FAILED = "This account could not be counted.";
export const ANNOUNCEMENT_NOT_SENT = "The announcement could not be sent. Try again.";

/**
 * Runs a server function body. On a failure, logs the real error under
 * `where` and throws `sentence` instead. Anything that is not an Error (a
 * redirect or notFound the router throws on purpose) passes through as is.
 */
export async function plainOnFailure<T>(
  where: string,
  sentence: string,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    // Already one plain sentence (the admin check could not run): keep it.
    if (error.message === ACCESS_NOT_CHECKED) throw error;
    console.error(`${where}: load failed`, error.message);
    throw new Error(sentence);
  }
}

/** What every platform admin helper says when the is_platform_admin check
 *  itself failed (#1481). Not a refusal: the answer never came back. */
export const ACCESS_NOT_CHECKED = "Your access could not be checked. Try again.";

/** Logs the admin check's own error under `where` and returns the error to
 *  throw, which carries only ACCESS_NOT_CHECKED. */
export function accessNotChecked(error: unknown, where: string): Error {
  const message = error && typeof error === "object" && "message" in error ? String(error.message) : String(error);
  console.error(`${where}: admin check failed`, message);
  return new Error(ACCESS_NOT_CHECKED);
}
