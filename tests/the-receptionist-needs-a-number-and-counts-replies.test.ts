import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  RECEPTIONIST_NEEDS_NUMBER,
  RECEPTIONIST_VOICE_LAUNCHED,
  receptionistNumberRefusal,
} from "@/lib/receptionist-number";
import {
  AI_ACTION_COUNTING_SENTENCE,
  aiAllowanceWarningReason,
  aiOverageTermsLine,
} from "@/lib/ai-usage-wording";
import { REVIEW_KIND_COPY } from "@/lib/review-queue";

const read = (p: string) => readFileSync(p, "utf8");

describe("#1215 counting sentence", () => {
  it("says one action is one reply, not one conversation", () => {
    expect(AI_ACTION_COUNTING_SENTENCE).toBe("One action is one reply to a text.");
    const page = read("src/routes/_authenticated/settings.ai.tsx");
    expect(page).not.toMatch(/counts once however many replies/);
    expect(aiOverageTermsLine(1000, 2)).toContain(AI_ACTION_COUNTING_SENTENCE);
    expect(aiOverageTermsLine(1000, 2)).toBe(
      "1,000 AI actions a month included, then $0.02 each. One action is one reply to a text.",
    );
  });
});

describe("#1215 no price in the store apps", () => {
  const page = read("src/routes/_authenticated/settings.ai.tsx");
  it("gates the overage amount, the rate line and the ceiling on saasPurchaseAllowed", () => {
    expect(page).toMatch(/showMoney = saasPurchaseAllowed\(platform\(\)\)/);
    expect(page).toMatch(/showMoney && d\.overageCents > 0/);
    expect(page).toMatch(/!unlimited && rate != null && d\.actionsIncluded != null && showMoney/);
    expect(page).toMatch(
      /!unlimited && showMoney && \(\s*<div className="space-y-1 border-t pt-3">/,
    );
  });
  it("the 80% warning text carries no price or way to pay", () => {
    const text = aiAllowanceWarningReason(820, 1000);
    expect(text).not.toMatch(/\$|each|invoice|Settings/);
    expect(text.length).toBeLessThanOrEqual(500);
    expect(read("src/lib/ai-usage.server.ts")).toMatch(/aiAllowanceWarningReason\(/);
  });
  it("the review queue line carries no price or invoice", () => {
    const c = REVIEW_KIND_COPY.ai_allowance_warning;
    expect(`${c.whatItMeans} ${c.howToFix}`).not.toMatch(/\$|invoice|ceiling|spend/i);
  });
});

describe("#1215 approved number", () => {
  it("only an active Managed texting number passes", () => {
    expect(receptionistNumberRefusal("active")).toBeNull();
    for (const s of ["not_started", "needs_details", "in_review", undefined, null] as const) {
      expect(receptionistNumberRefusal(s as never)).toBe(RECEPTIONIST_NEEDS_NUMBER);
    }
  });
  it("is checked before enabling and before any Stripe work when buying", () => {
    const fn = read("src/lib/ai-receptionist.functions.ts");
    expect(fn).toMatch(
      /if \(data\.enabled\) \{[\s\S]*?receptionistNumberRefusal\(await managedTextingStateFor/,
    );
    const addons = read("src/lib/platform-addons.functions.ts");
    const at = addons.indexOf('addon.slug === "ai-receptionist"');
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(addons.indexOf("stripe_subscription_id", at) + 1);
    expect(addons.slice(at, at + 500)).toMatch(/receptionistNumberRefusal/);
  });
});

describe("#1215 calls switch", () => {
  it("is off, hidden in the page and refused by the server", () => {
    expect(RECEPTIONIST_VOICE_LAUNCHED).toBe(false);
    const page = read("src/routes/_authenticated/settings.ai-receptionist.tsx");
    expect(page).toMatch(/RECEPTIONIST_VOICE_LAUNCHED && \(/);
    expect(page).toMatch(/\.\.\.\(RECEPTIONIST_VOICE_LAUNCHED\s*\?/);
    expect(read("src/lib/ai-receptionist.functions.ts")).toMatch(
      /data\.voice_enabled && !RECEPTIONIST_VOICE_LAUNCHED/,
    );
  });
});
