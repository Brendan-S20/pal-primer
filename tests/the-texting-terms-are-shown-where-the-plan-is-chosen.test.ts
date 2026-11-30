import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_TEXTING_TERMS,
  overageCents,
  textingTermsLine,
  textingTermsShort,
} from "@/lib/sms-segments";
import { TEXTING_USAGE_BILLING_LIVE } from "@/lib/texting-launch";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

// Launch-readiness P1 from the Stripe audit: houndstack.com/pricing and the
// Stripe overage invoice item both say texting is 1,000 texts a month, then
// $10 per extra 500, but the in-app screens where a business picks a plan or
// adds texting never said so. The wording below is the live site's, checked
// on 2026-11-30.
describe("the texting overage terms are shown where the plan is chosen", () => {
  it("states the site's terms, from the numbers the bill uses", () => {
    expect(textingTermsShort()).toBe("1,000 texts a month included, then $10 per extra 500");
    expect(textingTermsLine()).toBe(
      "Includes 1,000 texts a month, counting texts sent and received; after that it is $10 for each extra 500. A text is one segment: up to 160 characters, or 70 with emoji.",
    );
    // The words and the bill agree: 1,001 texts is one $10 block.
    expect(overageCents(DEFAULT_TEXTING_TERMS.included + 1)).toBe(1000);
  });

  it("follows the terms if they ever change, instead of a second copy of them", () => {
    const t = { included: 2000, blockSize: 250, blockCents: 750, ceilingBlocks: 5 };
    expect(textingTermsShort(t)).toBe("2,000 texts a month included, then $7.50 per extra 250");
  });

  it("the plan picker shows the terms under the plan cards", () => {
    const src = read("src/components/billing/PlanPicker.tsx");
    expect(src).toMatch(/data-testid="plan-picker-texting-terms"/);
    expect(src).toMatch(/\{textingTermsShort\(\)\}/);
  });

  it("the Managed texting card and its Add confirmation show the terms", () => {
    const src = read("src/routes/_authenticated/settings.billing.tsx");
    expect(src).toMatch(/data-testid="managed-texting-terms"/);
    const confirmAt = src.indexOf("Add ${a.name} to your plan?");
    expect(confirmAt, "the add confirmation moved; this test is measuring nothing").toBeGreaterThan(
      0,
    );
    expect(src.slice(confirmAt, confirmAt + 600)).toMatch(
      /MANAGED_TEXTING_SLUG \? `\$\{textingTermsLine\(\)\} `/,
    );
  });

  it("Settings → Texting names the terms where it sends you to add texting", () => {
    const src = read("src/routes/_authenticated/settings.sms.tsx");
    // A price is a purchase prompt, so a store build never shows it.
    expect(src).toMatch(
      /saasPurchaseAllowed\(platform\(\)\) && <> It comes with \{textingTermsShort\(\)\}\.<\/>/,
    );
  });

  it("showing the terms does not switch usage billing on", () => {
    expect(TEXTING_USAGE_BILLING_LIVE).toBe(false);
  });
});
