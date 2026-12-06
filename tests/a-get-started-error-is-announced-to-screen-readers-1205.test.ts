import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// #1205: the submit errors on Get started were plain paragraphs, so a screen
// reader said nothing when "Create my workspace" or "Create account and join"
// failed. Source check: every `{error && <p ...>{error}</p>}` carries role="alert".
const src = readFileSync("src/routes/get-started.tsx", "utf8");

describe("Get started submit errors", () => {
  it("has the three error lines, each with role=alert", () => {
    const blocks = src.match(/\{error && \(?\s*<p[^>]*>\s*\{error\}\s*<\/p>/g) ?? [];
    expect(blocks).toHaveLength(3);
    for (const b of blocks) expect(b).toContain('role="alert"');
  });
});
