// /no-workspace for a visitor with no session (found signed out at 390/1280).
//
// The page said "This account is signed in to HoundStack", offered "Check for
// an invitation" and a "Finish setup" form that only bounced to /auth. A
// signed-out visitor now gets a plain "You're signed out" card with a Sign in
// link, and the route renders it when the session check finds no user.

import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));

const ROOT = join(import.meta.dirname, "..");

describe("/no-workspace with no session", () => {
  it("says the visitor is signed out and links to /auth, with no signed-in claim or form", async () => {
    const { NoWorkspaceSignedOut } = await import("@/components/NoWorkspaceSignedOut");
    const html = renderToStaticMarkup(<NoWorkspaceSignedOut />);
    expect(html).toContain("signed out");
    expect(html).toContain('href="/auth"');
    expect(html).not.toMatch(/is signed in/);
    expect(html).not.toMatch(/<form|Finish setup|Check for an invitation/);
  });

  it("the route shows it when getUser returns no user, and only then", () => {
    const src = readFileSync(join(ROOT, "src/routes/no-workspace.tsx"), "utf8");
    expect(src).toContain("setSignedIn(!!data.user)");
    expect(src).toMatch(/if \(signedIn === false\) \{[\s\S]*?<NoWorkspaceSignedOut \/>/);
  });
});
