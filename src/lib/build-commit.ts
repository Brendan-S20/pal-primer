// The commit the running site was built from, for Platform -> Health.
//
// Order: (1) the `data-commit-sha` attribute the host puts on a script tag in
// the served HTML, read in the browser only; (2) the monitoring release label
// vite.config.ts bakes in (`houndstack@<12 hex>`); (3) null, shown as
// "unknown". Only that one attribute is read. The tag also carries a context
// token, which is never read, stored or shown.
type Commit = { short: string; url: string };

const HEX = /^[0-9a-f]{7,40}$/;

function toCommit(sha: string): Commit {
  return {
    short: sha.slice(0, 7),
    url: `https://github.com/Brendan-S20/pal-primer/commit/${sha}`,
  };
}

/** The served commit, or null. Browser only; null on the server. */
export function servedCommitSha(doc: Document | undefined = typeof document === "undefined" ? undefined : document): string | null {
  const value = doc?.querySelector("script[data-commit-sha]")?.getAttribute("data-commit-sha")?.trim().toLowerCase();
  return value && HEX.test(value) ? value : null;
}

export function releaseLabelCommit(
  release: string | undefined | null = import.meta.env.VITE_SENTRY_RELEASE,
): string | null {
  const m = /^houndstack@([0-9a-f]{7,40})$/.exec((release ?? "").trim());
  return m ? m[1] : null;
}

export function buildCommit(
  release: string | undefined | null = import.meta.env.VITE_SENTRY_RELEASE,
  doc?: Document,
): Commit | null {
  const sha = servedCommitSha(doc) ?? releaseLabelCommit(release);
  return sha ? toCommit(sha) : null;
}
