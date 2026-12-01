import { describe, expect, it } from "vitest";
import { TRIAL_COPY } from "@/lib/trial";
import { nonOwnerLockedNotice } from "@/lib/account-lock";
import { nonOwnerEndedNotice } from "@/components/TrialBanner";

// The iOS and Android apps sell nothing of HoundStack's (app-store-billing), so
// their copy states the account's facts with no purchase verb and no
// destination. The web keeps its own words. Rendered in both builds by
// tests/viewports/the-store-app-has-no-way-toward-buying.spec.ts.
const PURCHASE =
  /\b(choose a plan|pick a plan|upgrade|subscribe|subscribed|checkout|buy|purchase|reactivate)\b/i;
const DESTINATION = /houndstack\.com|https?:|on the web/i;

describe("the store build's trial and lock copy", () => {
  for (const [phase, copy] of Object.entries(TRIAL_COPY)) {
    it(`${phase}: the store body keeps the facts and drops the verbs`, () => {
      expect(copy.storeBody).not.toMatch(PURCHASE);
      expect(copy.storeBody).not.toMatch(DESTINATION);
      // Visibility stays: the data-retention fact is in both.
      expect(copy.storeBody).toMatch(/30 days/);
      // The web copy is untouched.
      expect(copy.body).toMatch(/choose a plan/i);
    });
  }

  it("a non-owner on a locked account is told whose move it is, without 'subscribe'", () => {
    for (const reason of ["trial_ended", "plan_ended"] as const) {
      expect(nonOwnerLockedNotice(reason, false)).not.toMatch(PURCHASE);
      expect(nonOwnerLockedNotice(reason, false)).toMatch(/The owner manages the plan\.$/);
      expect(nonOwnerLockedNotice(reason)).toMatch(/Ask the owner to subscribe\.$/);
    }
    expect(nonOwnerEndedNotice("expired", false)).toBe(
      "This account's trial has ended. The owner manages the plan.",
    );
    expect(nonOwnerEndedNotice("trialing", false)).toBeNull();
  });
});
