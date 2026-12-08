import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  REVIEW_URL_PROBLEM,
  referralRewardCents,
  reviewUrlProblem,
} from "@/lib/review-settings-form";

// Settings walk, 2026-12-07: "QA walk" in the Google review URL showed a toast
// of raw zod JSON ([ { "validation": "url", ... } ]).

describe("review link", () => {
  it("is fine empty or as a web address", () => {
    expect(reviewUrlProblem("")).toBeNull();
    expect(reviewUrlProblem("  ")).toBeNull();
    expect(reviewUrlProblem("https://g.page/r/abc/review")).toBeNull();
    expect(reviewUrlProblem("http://example.com/review")).toBeNull();
  });
  it("names the problem in words when it is not a link", () => {
    expect(reviewUrlProblem("QA walk")).toBe(REVIEW_URL_PROBLEM);
    expect(reviewUrlProblem("g.page/r/abc")).toBe(REVIEW_URL_PROBLEM);
    expect(reviewUrlProblem("javascript:alert(1)")).toBe(REVIEW_URL_PROBLEM);
  });
  it("matches the server's 500-character cap", () => {
    expect(reviewUrlProblem("https://g.page/" + "a".repeat(500))).toMatch(/500 characters/);
  });
});

describe("referral reward", () => {
  it("reads dollars as cents and empty as $0", () => {
    expect(referralRewardCents("20.00")).toBe(2000);
    expect(referralRewardCents("")).toBe(0);
    expect(referralRewardCents("1000")).toBe(100000);
  });
  it("refuses what the server would", () => {
    expect(referralRewardCents("-5")).toBeNull();
    expect(referralRewardCents("1000.01")).toBeNull();
    expect(referralRewardCents("abc")).toBeNull();
  });
});

describe("the page", () => {
  const src = readFileSync("src/routes/_authenticated/settings.reviews.tsx", "utf8");
  it("checks before saving and never toasts the validator's JSON", () => {
    expect(src).toMatch(/reviewUrlProblem\(url\)/);
    expect(src).not.toMatch(/onError: \(e: Error\) => toast\.error\(e\.message\)/);
  });
  it("ties each label to its field", () => {
    expect(src).toMatch(/htmlFor="review-url"/);
    expect(src).toMatch(/id="review-url"/);
    expect(src).toMatch(/htmlFor="review-template"/);
  });
});
