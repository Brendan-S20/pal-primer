// "Opt out of texts" -- in the footer of /auth and every legal page -- goes to
// /legal/sms#opt-out. The legal pages have a sticky header, and nothing gave a
// section a scroll margin, so the browser put #opt-out at y=0, behind it. At
// 390 the heading "How to opt out" was hidden entirely and the page opened on
// the middle of the STOP bullet; on desktop it was cut in half (#1144).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

const shell = read("src/components/LegalShell.tsx");
const sms = read("src/routes/legal.sms.tsx");
const footer = read("src/components/PublicFooter.tsx");

describe("a link to a legal section lands below the sticky header", () => {
  it("the footer still links to the opt-out section, and the section still has that id", () => {
    expect(footer).toMatch(/to="\/legal\/sms"\s+hash="opt-out"/);
    expect(sms).toMatch(/<section id="opt-out">/);
  });

  it("the header is sticky, so anchors need room", () => {
    expect(shell).toMatch(/className="sticky top-0/);
  });

  it("every element with an id in the legal content has a scroll margin that clears the header", () => {
    const m = shell.match(/\[&_\[id\]\]:scroll-mt-\[calc\((\d+(?:\.\d+)?)rem\+env\(safe-area-inset-top\)\)\]/);
    expect(m, "LegalShell's content wrapper sets [&_[id]]:scroll-mt").not.toBeNull();
    // Header: py-2 (16px) + a 44px back button + 1px border = 61px.
    // The margin has to be more than that, in rem at 16px.
    expect(Number(m![1]) * 16).toBeGreaterThan(61);
  });
});
