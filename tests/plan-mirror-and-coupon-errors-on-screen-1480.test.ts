// #1480: on the Plans and Coupons pages, Stripe's own text stays on screen
// (Brendan, Dec 11: only HoundStack staff see it, and it helps fix a price).
// Database text and developer text do not.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readableError, COULDNT_REACH } from "@/lib/readable-error";

const PLAN_NOT_SAVED = "The plan could not be saved. Try again.";

describe("the Mirror to Stripe toast", () => {
  const page = readFileSync("src/routes/platform.plans.tsx", "utf8");

  it("goes through readableError with the plan sentence, not e.message", () => {
    expect(page).toContain("toast.error(readableError(e, PLAN_NOT_SAVED)");
    expect(page).not.toMatch(/toast\.error\(e\.message/);
  });

  it("keeps Stripe's sentence as it is", () => {
    const stripe = "No such price: 'price_123'";
    expect(readableError(new Error(stripe), PLAN_NOT_SAVED)).toBe(stripe);
  });

  it("turns a dropped connection or a validator's issue list into plain words", () => {
    expect(readableError(new TypeError("Failed to fetch"), PLAN_NOT_SAVED)).toBe(COULDNT_REACH);
    const issues = JSON.stringify([{ code: "invalid_string", path: ["planId"], message: "Invalid uuid" }]);
    expect(readableError(new Error(issues), PLAN_NOT_SAVED)).toBe(PLAN_NOT_SAVED);
  });
});

describe("createPlatformCoupon", () => {
  const src = readFileSync("src/lib/platform-billing.functions.ts", "utf8");

  it("asks for a missing amount in words, not column names", () => {
    expect(src).toContain('"Enter a percent off or an amount off."');
    expect(src).toContain('"Enter how many months the discount repeats."');
    expect(src).not.toMatch(/throw new Error\("[^"]*(percent_off|amount_off_cents|duration_in_months)/);
  });
});
