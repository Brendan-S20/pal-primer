// A link that opened the app, held until the app knows who is signed in.
//
// On a cold start the app boots at `/`, routes/index.tsx sends that to
// /auth, and /auth's landing effect sends a signed-in user to their role's
// page. A tapped link (an Android App Link, or the iPhone Live Activity's
// consulting.thenorth.houndstack://open/my-day?...) arrives as appUrlOpen in
// the middle of all that. Pushed straight away, it lost to one of two
// things: the router's own first redirect to /auth, which finished after the
// push, or /auth's landing navigate, which ran after the guard bounced the
// link back to /auth while the session was still being read. Either way the
// person landed on My Day or the dashboard, not on what they tapped (#621).
//
// So the link is held here instead of pushed, and delivered by whichever
// comes first:
//
//   - the app is already past sign-in (a warm app): routeDeepLink pushes it
//     once the router is idle;
//   - /auth decides where a signed-in person lands: it takes the held link
//     and goes there instead of the role landing (src/routes/auth.tsx).
//
// A page that does not need a session (an invitation) never waits for /auth:
// it is pushed once the router is idle, signed in or not.
//
// None of that helped on a real phone until the link reached the root at all:
// Capacitor hands a cold-start link to the first appUrlOpen listener only, and
// /auth's OAuth listener used to be first and drop it. See lib/app-url-open.ts.

import { takeWaitingAppUrl } from "@/lib/app-url-open";

/** A link older than this is not what the person is doing now. It covers a
 *  link held through onboarding or a long wait on the sign-in form, which a
 *  much later landing would otherwise deliver out of nowhere. */
export const DEEP_LINK_TTL_MS = 10 * 60_000;

let held: { path: string; at: number } | null = null;
/** /auth has already sent this session on. A link arriving after that, while
 *  the router still reads /auth, has nobody left to take it, so it is pushed. */
let landed = false;

/** Hold a link until something can deliver it. A bare `/` is "open the
 *  app", not a target, so it is not held. A later link replaces an earlier
 *  one: the last tap is the one the person meant. */
export function holdDeepLink(path: string, now = Date.now()): void {
  const inApp = inAppPath(path);
  if (!inApp) return;
  held = { path: inApp, at: now };
}

/**
 * The in-app path a link names, or null when it names nothing worth holding.
 *
 * Delivered with `router.history.push`, which takes a PATH: a full URL there
 * is pushed as a path segment and draws a not-found page. And /auth is never
 * a destination: holding it sends a person who has just signed in straight
 * back to the sign-in form, which is the #785 screen with no error on it.
 * Bare `/` is "open the app", not a target.
 */
export function inAppPath(link: string): string | null {
  if (!link) return null;
  let path = link;
  if (/^[a-z][a-z0-9+.-]*:/i.test(link) || link.startsWith("//")) {
    try {
      const base = typeof window === "undefined" ? undefined : window.location?.origin;
      const url = new URL(link, base);
      if (base && url.origin !== base) return null;
      path = url.pathname + url.search + url.hash;
    } catch {
      return null;
    }
  }
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  const pathname = path.split(/[?#]/)[0];
  if (pathname === "/" || pathname === "" || pathname === "/auth" || pathname.startsWith("/auth/"))
    return null;
  return path;
}

/** A sign-out on purpose is under way or done, and nobody has signed in
 *  since: the page being left belongs to the session that ended (#785). */
let signingOut = false;

/** The guard's, and a save's, "come back here after sign-in" (#659): an
 *  in-app path, never /auth, and nothing while a sign-out is under way. A
 *  tapped app link goes through holdDeepLink and is still held.
 *
 *  My Day comes back without the day it was on (#1011): see onToday. */
export function holdReturnPath(path: string, now = Date.now()): void {
  if (signingOut) return;
  holdDeepLink(isJustTapped(path, now) ? path : onToday(path), now);
}

/** How long after a tapped link is pushed the guard may still be bouncing
 *  that same navigation. */
const TAP_BOUNCE_MS = 60_000;
let tapped: { path: string; at: number } | null = null;

/** A tapped link is about to be pushed. If the guard bounces it, the day it
 *  names is the one the person asked for, not a leftover. */
export function noteTappedLink(path: string, now = Date.now()): void {
  tapped = { path, at: now };
}

/** Added to the My day link a notification tap opens when that tap is a full
 *  page load, so nothing in the app's memory saw it: by public/push-handlers.js
 *  for a web push, and by webTapHref for a row on the Alerts page. */
export const WEB_TAP_PARAM = "tapped";

/** The href for a notification row: a My day link carries the tap flag, any
 *  other link is left as it is. */
export function webTapHref(link: string): string {
  const query = myDayQuery(link);
  if (!query) return link;
  query.set(WEB_TAP_PARAM, "1");
  const [beforeHash, ...hash] = link.split("#");
  return [`${beforeHash.split("?")[0]}?${query.toString()}`, ...hash].join("#");
}

/**
 * Called by the guard before anything else. For a flagged address: note it as
 * a tapped link and return its query without the flag, for the guard to
 * replace the address with. The flag must not stay in the address, or the day
 * left on screen would pass for a tap at the next sign-in. Null otherwise.
 */
export function takeWebTap(path: string, now = Date.now()): Record<string, string> | null {
  const query = myDayQuery(path);
  if (!query?.has(WEB_TAP_PARAM)) return null;
  query.delete(WEB_TAP_PARAM);
  noteTappedLink(`/my-day?${query.toString()}`, now);
  return Object.fromEntries(query);
}

const myDayQuery = (path: string): URLSearchParams | null => {
  const [beforeHash] = path.split("#");
  const [pathname, ...query] = beforeHash.split("?");
  return pathname === "/my-day" || pathname === "/my-day/"
    ? new URLSearchParams(query.join("?"))
    : null;
};

/** Compared by day and stop: the router may re-write the rest of the URL. */
function isJustTapped(path: string, now: number): boolean {
  if (!tapped || now - tapped.at > TAP_BOUNCE_MS) return false;
  const asked = myDayQuery(tapped.path);
  const back = myDayQuery(path);
  if (!asked || !back) return false;
  return ["date", "visit"].every((k) => asked.get(k) === back.get(k));
}

/**
 * A fresh sign-in opens My Day on the business's today (#1011). The `?date=`
 * left in the address is whatever day was on screen when the session ended,
 * and a tech signing back in days later got that old list, with its stops
 * marked missed. The stop and lock-screen action belong to that day, so they
 * go with it. Whose day an office role was previewing (`staff`) stays.
 */
function onToday(path: string): string {
  const query = myDayQuery(path);
  if (!query) return path;
  for (const key of ["date", "visit", "action"]) query.delete(key);
  const rest = query.toString();
  return rest ? `/my-day?${rest}` : "/my-day";
}

/** An intentional sign-out starts: drop any held link, and hold no return
 *  path until somebody signs in. */
export function beginSignOut(): void {
  forgetDeepLink();
  tapped = null;
  signingOut = true;
}

/** A password was accepted, or /auth found a session: the guard may hold a
 *  page again. */
export function signedInAgain(): void {
  signingOut = false;
}

/** The held link, left in place, or null when there is none or it is stale. */
export function peekDeepLink(now = Date.now()): string | null {
  if (held && now - held.at > DEEP_LINK_TTL_MS) held = null;
  return held?.path ?? null;
}

/** The held link, cleared, or null when there is none or it is stale. */
export function takeDeepLink(now = Date.now()): string | null {
  const path = peekDeepLink(now);
  held = null;
  return path;
}

/** /auth calls this when it sends a signed-in person on. */
export function markLanded(): void {
  landed = true;
}

/**
 * /auth is sending a signed-in person on: the link they tapped, if there is
 * one, or null for their role landing. Two places a link can be waiting:
 * held here by the root, or still in lib/app-url-open.ts because it reached
 * the app's one appUrlOpen listener before the root subscribed. On a cold
 * start the second is the usual case, since /auth subscribes (for the OAuth
 * hand-back) several imports ahead of the root (#621).
 */
export function takeLinkForLanding(now = Date.now()): string | null {
  markLanded();
  const link = takeDeepLink(now) ?? takeWaitingAppUrl("path");
  const path = link ? inAppPath(link) : null;
  // Still the tapped link if the guard bounces it from here (#1011).
  if (path) noteTappedLink(path, now);
  return path;
}

/** Sign-out: a held link belongs to the person who tapped it, not to the
 *  next account that signs in on this phone, and the next landing is a new
 *  one. */
export function forgetDeepLink(): void {
  held = null;
  landed = false;
  // And one still waiting to be sorted to the root (lib/app-url-open.ts):
  // it is the same tap, and belongs to the same person.
  takeWaitingAppUrl("path");
}

/** Pages a link may open without anyone signed in. Each handles a missing
 *  session itself. */
const NEEDS_NO_SESSION = [
  "/invite/",
  // A recovery link is the way back in for somebody who cannot sign in; it
  // brings its own session, and /auth must not land it first.
  "/reset-password",
];

export function needsSession(path: string): boolean {
  return !NEEDS_NO_SESSION.some((p) => path.startsWith(p));
}

/** The screens a launch passes through before it knows who is signed in. A
 *  link that needs a session waits on these for /auth to deliver it. */
const LANDING_PATHS = ["/", "/auth"];

/**
 * May /auth still send a signed-in person to their ROLE landing? Only while
 * the app is on a landing screen.
 *
 * /auth works out who is signed in over two or three round trips (identity,
 * bootstrap, landing path). A link that needs no session, an invitation, is
 * pushed by the root as soon as the router is idle and does not wait for
 * that. Until #621's second pass, /auth then finished its round trips and
 * navigated to the role landing anyway: the push had moved the router to
 * /invite/<token>, but on a cold start the invite page's code is still
 * loading from the bundle, /auth is still mounted, its effect is not yet
 * cancelled, and its navigate() replaced the pending invitation with My Day.
 * So /auth reads where the router is GOING (router.latestLocation, which a
 * push moves at once) and stands aside if a link has already taken it
 * somewhere else.
 */
export function roleLandingStillOurs(pathname: string): boolean {
  return LANDING_PATHS.includes(pathname) || pathname.startsWith("/auth/");
}

export interface DeepLinkEnv {
  /** The router's current pathname. */
  pathname: () => string;
  /** Resolves when the router has no navigation in flight. */
  idle: () => Promise<void>;
  /** Go to an in-app path (with its search and hash). */
  push: (path: string) => void;
}

/**
 * What the appUrlOpen listener does with a link. Holds it, waits for the
 * router to settle (on a cold start, its first redirect to /auth), then
 * either pushes it or leaves it for /auth.
 */
export async function routeDeepLink(path: string, env: DeepLinkEnv): Promise<void> {
  holdDeepLink(path);
  await env.idle();
  const next = peekDeepLink();
  if (!next) return; // /auth took it while the router settled
  if (!landed && needsSession(next) && LANDING_PATHS.includes(env.pathname())) return;
  takeDeepLink();
  noteTappedLink(next);
  env.push(next);
}

/**
 * The root's SIGNED_OUT listener. A sign-out AFTER /auth landed somebody is
 * a person leaving: forget their link and their landing (forgetDeepLink).
 *
 * A sign-out BEFORE anybody landed is not. On a cold start whose saved
 * session has expired, supabase-js tries the refresh token while it starts
 * up, the auth server refuses it, and the client announces SIGNED_OUT, often
 * after the launch link is already held. Nobody has used the app on this
 * launch, so the person about to see the sign-in form is the person who
 * tapped the link; forgetting it there sent them to My Day after signing in,
 * the #621 symptom by another road. The TTL still bounds how long it waits.
 *
 * Neither case clears the note that a link was just tapped (#1011): when the
 * server refuses the session a tap runs into, SIGNED_OUT arrives before the
 * guard holds that very link. Only a deliberate sign-out (beginSignOut) does.
 */
export function signedOut(): void {
  if (!landed) return;
  forgetDeepLink();
}

/** Tests only. */
export function __resetDeepLinkForTests(): void {
  forgetDeepLink();
  tapped = null;
  signingOut = false;
}
