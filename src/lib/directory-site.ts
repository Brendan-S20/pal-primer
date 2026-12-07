// Where HoundStack's pet-pro directory (#630) lives, and what it is called.
// THE ONE PLACE the directory's domain is written down.
//
// Brendan, 2026-11-09: the directory's domain and brand is mypets.services.
// Since then the domain has been attached: the directory app
// (Brendan-S20/mypets) serves every listing at https://{brand}/{slug}, with
// its quote form at /{slug}/quote and the search at /. It 308-redirects
// the old /pros/... paths to those. So, from 2026-12-07 (Brendan: "Let's
// utilize the mypets.services"):
//   * the name appears here and nowhere else in src/ (a test counts);
//   * every link to a business's public listing is built by
//     directoryListingUrl(), never by hand. Settings > Directory's "View
//     profile" used to open the app's own relative /pros/{slug};
//   * the canonical and og:url of the app's /pros pages name the same page
//     on the directory's domain, at the directory's own path
//     (directorySitePath), not at a /pros path the domain only redirects.
//     DIRECTORY_ORIGIN in the server's environment still overrides it.
// No DNS record, Vercel project domain or deployment step is in this code.

import { appOrigin } from "@/lib/app-origin";

/** The directory's brand, as a visitor reads it in the page header and the
 *  tab title. */
export const DIRECTORY_BRAND = "mypets.services";

/** The directory's own site: where a listing lives for the public. */
export const DIRECTORY_SITE_ORIGIN = `https://${DIRECTORY_BRAND}`;

/** The slug pattern a listing address may have (Settings > Directory saves
 *  3 to 60 of these; mypets accepts up to 80). */
const LISTING_SLUG = /^[a-z0-9-]{1,80}$/;

/**
 * The public address of one business's listing, https://{brand}/{slug}.
 * Null for a missing or malformed slug, so a caller shows no link rather
 * than one to the search page: an empty slug used to make "View profile"
 * open /pros/, which redirects to the directory's search.
 */
export function directoryListingUrl(slug: string | null | undefined): string | null {
  const s = (slug ?? "").trim();
  return LISTING_SLUG.test(s) ? `${DIRECTORY_SITE_ORIGIN}/${s}` : null;
}

/**
 * The directory site's path for one of the app's /pros paths:
 * /pros -> /, /pros/compare -> /compare, /pros/{slug} -> /{slug},
 * /pros/{slug}/quote -> /{slug}/quote. Anything else is returned unchanged.
 */
export function directorySitePath(appPath: string): string {
  if (appPath === "/pros" || appPath === "/pros/") return "/";
  return appPath.startsWith("/pros/") ? appPath.slice("/pros".length) : appPath;
}

/**
 * The origin directory pages call their own (canonical, og:url).
 *
 * `DIRECTORY_ORIGIN` when the server's environment sets it to an https URL;
 * otherwise the directory's own site, which serves every listing.
 */
export function directoryOrigin(): string {
  const env = typeof process !== "undefined" ? process.env : undefined;
  const configured = env?.DIRECTORY_ORIGIN?.trim();
  if (configured && /^https:\/\/[a-z0-9.-]+(:\d+)?\/?$/i.test(configured)) {
    return configured.replace(/\/+$/, "");
  }
  return DIRECTORY_SITE_ORIGIN;
}

/** The canonical URL for one of the app's /pros paths: on the directory's
 *  site at its own path, or unchanged when the origin is the app itself. */
export function directoryCanonicalUrl(appPath: string, origin = directoryOrigin()): string {
  return `${origin}${origin === appOrigin() ? appPath : directorySitePath(appPath)}`;
}

/**
 * The `ref` the directory app adds to a booking hand-off (#630, step 7):
 * /d/{directory slug}/book sends a visitor on to the business's own
 * /signup/{slug}?...&ref=<this>, and a lead or a signup started with it is
 * tagged as a directory booking (LEAD_SOURCE.directoryBooking). The brand's
 * first label, derived rather than spelled, so the name stays written once.
 */
export const DIRECTORY_REF = DIRECTORY_BRAND.split(".")[0];
