// Links inside the legal pages' prose had no underline and inherited the text
// colour (Tailwind preflight resets `a`), so "See the SMS Consent & Messaging
// Policy" read as plain words (#1155). The shell's content wrapper must style
// every anchor it wraps.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

const shell = read("src/components/LegalShell.tsx");

describe("legal prose links are visibly links", () => {
  const wrapper = shell.match(/<div className="(mt-8 space-y-8[^"]*)"/);

  it("finds the content wrapper", () => {
    expect(wrapper).not.toBeNull();
  });

  it("underlines every anchor inside the content", () => {
    expect(wrapper![1]).toContain("[&_a]:underline");
  });

  it("gives anchors a colour that differs from the body text", () => {
    expect(wrapper![1]).toContain("[&_a]:text-primary");
  });

  it("the legal pages still use bare anchors, which is why the shell has to style them", () => {
    expect(read("src/routes/legal.terms.tsx")).toContain('<a href="/legal/sms">');
  });
});
