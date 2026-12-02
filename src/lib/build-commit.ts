// The commit this build was made from, for Platform -> Health. Read from the
// monitoring release label vite.config.ts bakes in at build time
// (`houndstack@<12 hex>`), so there is no server call and nothing to stub.
// Null when the build had no commit (no CI sha and no checkout) or the label
// was set by hand to something else.
export function buildCommit(
  release: string | undefined | null = import.meta.env.VITE_SENTRY_RELEASE,
): { short: string; url: string } | null {
  const m = /^houndstack@([0-9a-f]{7,40})$/.exec((release ?? "").trim());
  if (!m) return null;
  return {
    short: m[1].slice(0, 7),
    url: `https://github.com/Brendan-S20/pal-primer/commit/${m[1]}`,
  };
}
