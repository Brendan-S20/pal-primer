// Settings → Reviews & referrals: what is wrong with the form, in words an
// owner can act on, before it is sent.
//
// The server validates the same fields with zod, and a failed parse came back
// as the raw issue list: typing "my google page" in the review link showed a
// toast reading [ { "validation": "url", "code": "invalid_string", ... } ].
// These checks match the server's limits so a save that passes here is not
// refused there.

export const REVIEW_URL_MAX = 500;
export const REFERRAL_REWARD_MAX_CENTS = 1_000_00;

export const REVIEW_URL_PROBLEM =
  "Paste the full review link from Google, starting with https://";
export const REVIEW_URL_TOO_LONG = `Keep the review link under ${REVIEW_URL_MAX} characters.`;
export const REWARD_PROBLEM = "Enter a reward from $0 to $1,000.";

/** The review link's problem, or null when it is empty or a web address. */
export function reviewUrlProblem(raw: string): string | null {
  const url = raw.trim();
  if (!url) return null;
  if (url.length > REVIEW_URL_MAX) return REVIEW_URL_TOO_LONG;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? null : REVIEW_URL_PROBLEM;
  } catch {
    return REVIEW_URL_PROBLEM;
  }
}

/** The reward in cents, or null when it is not a number from 0 to the cap. */
export function referralRewardCents(raw: string): number | null {
  const text = raw.trim();
  if (!text) return 0;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0) return null;
  const cents = Math.round(n * 100);
  return cents > REFERRAL_REWARD_MAX_CENTS ? null : cents;
}

export const REVIEW_URL_FIELD_ID = "review-url";
export const REVIEW_REWARD_FIELD_ID = "review-reward";

/** The id of the first field a blocked save should take the owner to. */
export function firstProblemFieldId(
  urlProblem: string | null,
  rewardProblem: string | null,
): string | null {
  if (urlProblem) return REVIEW_URL_FIELD_ID;
  if (rewardProblem) return REVIEW_REWARD_FIELD_ID;
  return null;
}

// Rigel, #1239 at 390×664: Save sits below the fold, so a blocked save put
// its message above the screen and the tap looked like it did nothing. Bring
// the field into view and put the cursor in it.
export function revealField(doc: Pick<Document, "getElementById">, id: string | null): boolean {
  const el = id ? doc.getElementById(id) : null;
  if (!el) return false;
  el.scrollIntoView({ block: "center" });
  el.focus({ preventScroll: true });
  return true;
}
