// ── A SETTINGS LOAD THAT NEVER ANSWERS STILL ENDS (Settings > Services) ──
//
// Settings > Services sat on "Loading services…" with no way out (seen Nov
// 27). The page already turns a FAILED load into "We could not load your
// saved services" with Try again (#945), but a request that never answers
// never fails: React Query keeps the query loading for as long as the promise
// is pending. Rigel held the listServices request open on the live app and
// the page was still loading at 330 s, with no error and no button.
//
// So the wait gets a deadline. When it passes, the load rejects with
// SettingsLoadTimeout and the page draws its error with Try again. The same
// rule as the Payments page (#436, src/lib/payments-load.ts): every wait ends,
// and ends in something the owner can press.

import { isDefinitelyOffline } from "@/lib/offline/connectivity";

/** How long one settings list may take, sign-in session wait included. A
 *  normal load answers in well under a second, and Slow 3G in about 4 s, so
 *  twenty is generous on purpose. */
export const SETTINGS_LOAD_TIMEOUT_MS = 20_000;

export class SettingsLoadTimeout extends Error {
  constructor(what: string) {
    super(`Loading your ${what} took too long.`);
    this.name = "SettingsLoadTimeout";
  }
}

/** Reject with SettingsLoadTimeout if `p` has not settled within `ms`. The
 *  timer is cleared either way, so a fast answer leaves nothing behind. */
export function withLoadDeadline<T>(
  p: Promise<T>,
  what: string,
  ms: number = SETTINGS_LOAD_TIMEOUT_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SettingsLoadTimeout(what)), ms);
  });
  return Promise.race([p, deadline]).finally(() => clearTimeout(timer));
}

/** The app's own retry rule (src/router.tsx), except that a load which ran
 *  out of time is not tried again behind the owner's back: three more silent
 *  20 s waits would put the spinner back for over a minute. Try again is one
 *  press away. */
export function retryUnlessTimedOut(failureCount: number, error: unknown): boolean {
  if (error instanceof SettingsLoadTimeout) return false;
  if (isDefinitelyOffline()) return false;
  return failureCount < 3;
}
