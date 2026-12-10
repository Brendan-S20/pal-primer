// #1283: the portal's first request (portalContext) has retry: false. When it
// failed, contextQ had no data and the page said "This link has expired" about
// a good link. A failed request gets the "can't load" card; only an answer of
// valid: false (or no answer without an error) says the link expired.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(join(__dirname, "..", "src/routes/portal.$slug.$token.tsx"), "utf8");
const shell = src.slice(src.indexOf("function PortalShell"));

describe("the portal when its first request fails", () => {
  it("checks the error before it reads an empty answer as an expired link", () => {
    const failed = shell.indexOf("contextQ.isError");
    const expired = shell.indexOf('title="This link has expired"');
    expect(failed).toBeGreaterThan(-1);
    expect(expired).toBeGreaterThan(failed);
  });

  it("shows the existing can't-load wording, not the expiry wording", () => {
    const block = shell.slice(shell.indexOf("contextQ.isError"), shell.indexOf('title="This link has expired"'));
    expect(block).toContain("We can't load your account right now");
    expect(block).not.toContain("Portal links expire");
  });
});
