// "Still working" on the 12-hour question (#1011, C2).
//
// The owner's clock read "On the clock · 107h 47m": a shift left open for
// days. My Day already asked at 12 hours (QA row 22, #438), but only with
// Clock out, and only on My Day, which an owner working from the office pages
// may never open. The question now also offers "Still working", which puts
// it away for a few hours, and it is asked wherever the clock is.
//
// Answering "Still working" changes nothing on the shift: no clock-out, no
// edited time, no column. It is remembered on this device only, per shift, so
// no migration and no payroll record is touched. A new shift is a new id and
// is asked about afresh; another device asks on its own.

/** How long "Still working" puts the question away. */
export const STILL_WORKING_SNOOZE_MINUTES = 4 * 60;

const KEY_PREFIX = "houndstack:still-working-snooze:";
/** Fired on this window when a snooze is set, so every prompt hides at once. */
export const STILL_WORKING_SNOOZED_EVENT = "houndstack:still-working-snoozed";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function store(): Store | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** When the snooze for this shift ends (epoch ms), or null when there is none. */
export function snoozedUntil(entryId: string, s: Store | null = store()): number | null {
  if (!s) return null;
  try {
    const raw = s.getItem(KEY_PREFIX + entryId);
    const n = raw == null ? NaN : Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

/** True while "Still working" is holding the question back for this shift. */
export function isStillWorkingSnoozed(
  entryId: string,
  now: number,
  s: Store | null = store(),
): boolean {
  const until = snoozedUntil(entryId, s);
  return until != null && now < until;
}

/** Puts the question away for this shift; returns when it comes back. */
export function snoozeStillWorking(
  entryId: string,
  now: number,
  s: Store | null = store(),
): number {
  const until = now + STILL_WORKING_SNOOZE_MINUTES * 60_000;
  try {
    s?.setItem(KEY_PREFIX + entryId, String(until));
  } catch {
    // Private mode or a full disk: the question just comes back sooner.
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(STILL_WORKING_SNOOZED_EVENT));
  }
  return until;
}
