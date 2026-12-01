// The link inside an auth email, built by the send-email hook
// (src/routes/email/auth/webhook.ts).
//
// Supabase's hook payload carries a token_hash, not a URL. For most email
// types the link is Supabase's hosted verify endpoint, which checks the token
// and then redirects to `redirect_to`. For a PASSWORD RESET that redirect is
// the weak point (2026-11-09):
//
//   * Supabase only redirects to an allow-listed URL, and the list held exact
//     roots with no `/**`, so `/reset-password` fell back to the site URL,
//     the bare root, and the recovery arrived somewhere that did not expect it.
//   * The hosted endpoint spends the token on a GET, so a mail scanner that
//     prefetches links can use up a reset before the person clicks it.
//
// So a recovery link points at the app's own /reset-password with the
// token_hash, and the page verifies it with verifyOtp({ type: "recovery" }).
// No redirect, no allow-list, and nothing is spent until JavaScript runs in a
// real browser. The one exception is a reset requested inside the iOS app:
// that has to come back through the app's custom scheme, which only the
// hosted endpoint can redirect to.

import { NATIVE_OAUTH_REDIRECT } from "@/lib/native-oauth-redirect";

export type AuthEmailLinkInput = {
  supabaseUrl: string;
  tokenHash: string;
  type: string;
  /** email_data.redirect_to from the hook payload; may be empty. */
  redirectTo: string | null | undefined;
  /** email_data.site_url from the hook payload. */
  siteUrl: string | null | undefined;
  /** appOrigin(): the canonical host this deployment serves. */
  appOrigin: string;
};

function originOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

/** The pages on the app that an auth email may send its reader to. */
const EMAIL_DESTINATIONS = ["", "/", "/auth", "/reset-password"];

/**
 * Where an auth email's link may take its reader. Whoever asks the auth server
 * for an email chooses `redirect_to`, and needs no right to the inbox to do
 * it, so an invitation page reached that way would join the reader to the
 * asker's business. A path can be spelled too many ways to filter ("//invite",
 * "/%69nvite"), so nothing is filtered: only these addresses, written exactly
 * like this on this app or Supabase's site URL, and the iOS hand-back are kept.
 * Anything else becomes the app's /auth.
 */
export function emailDestination(
  asked: string,
  appOrigin: string,
  siteUrl: string | null | undefined,
): string {
  if (asked === NATIVE_OAUTH_REDIRECT) return asked;
  const canonical = appOrigin.replace(/\/+$/, "");
  const origins = [canonical, originOf(siteUrl)];
  const known = origins.some(
    (origin) => origin && EMAIL_DESTINATIONS.some((path) => asked === `${origin}${path}`),
  );
  return known ? asked : `${canonical}/auth`;
}

/** Where a sign-up confirmation email goes. It carries no token: opening it
 *  confirms nothing and signs nobody in. The page offers to send a
 *  set-password link, and that link is what confirms the address, after the
 *  auth server has removed whatever password the account held. */
export function finishSignupUrl(appOrigin: string): string {
  return `${appOrigin.replace(/\/+$/, "")}/reset-password?${FINISH_SIGNUP_QUERY}`;
}

export const FINISH_SIGNUP_QUERY = "finish=signup";

/** The two email types that confirm an address and keep the password the
 *  account already holds, which its reader may never have chosen. */
export function confirmsKeepingPassword(type: string): boolean {
  return type === "signup" || type === "email";
}

export function hostedVerifyUrl(i: AuthEmailLinkInput): string {
  const back = emailDestination(i.redirectTo || i.siteUrl || i.appOrigin, i.appOrigin, i.siteUrl);
  return (
    `${i.supabaseUrl.replace(/\/+$/, "")}/auth/v1/verify` +
    `?token=${encodeURIComponent(i.tokenHash)}` +
    `&type=${encodeURIComponent(i.type)}` +
    `&redirect_to=${encodeURIComponent(back)}`
  );
}

/**
 * The URL the email's button opens. A sign-up confirmation gets no working
 * confirmation link (finishSignupUrl). A recovery goes straight to
 * /reset-password on the app (on the origin it was requested from when that
 * is this app or Supabase's site URL, otherwise the canonical one); every
 * other type, and a recovery for the iOS app, goes through Supabase's hosted
 * verify endpoint as before.
 */
export function authEmailLink(i: AuthEmailLinkInput): string {
  if (confirmsKeepingPassword(i.type)) return finishSignupUrl(i.appOrigin);
  if (i.type !== "recovery") return hostedVerifyUrl(i);
  if (i.redirectTo === NATIVE_OAUTH_REDIRECT) return hostedVerifyUrl(i);

  const canonical = i.appOrigin.replace(/\/+$/, "");
  const trusted = new Set([canonical, originOf(i.siteUrl)].filter(Boolean) as string[]);
  const asked = originOf(i.redirectTo);
  const origin = asked && trusted.has(asked) ? asked : canonical;
  return (
    `${origin}/reset-password` + `?token_hash=${encodeURIComponent(i.tokenHash)}&type=recovery`
  );
}
