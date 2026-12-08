// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  REVIEW_REWARD_FIELD_ID,
  REVIEW_URL_FIELD_ID,
  firstProblemFieldId,
  revealField,
} from "@/lib/review-settings-form";

// Rigel, #1239 at 390×664: a Save blocked by a bad review link showed its
// message above the visible area, so the tap seemed to do nothing.

function form() {
  document.body.innerHTML = `
    <input id="${REVIEW_URL_FIELD_ID}" />
    <input id="${REVIEW_REWARD_FIELD_ID}" type="number" />
    <button>Save changes</button>`;
  const url = document.getElementById(REVIEW_URL_FIELD_ID) as HTMLInputElement;
  const reward = document.getElementById(REVIEW_REWARD_FIELD_ID) as HTMLInputElement;
  const save = document.querySelector("button") as HTMLButtonElement;
  save.focus();
  return { url, reward, save };
}

describe("a blocked save", () => {
  it("picks the link first, then the reward, and nothing when both are fine", () => {
    expect(firstProblemFieldId("bad", "bad")).toBe(REVIEW_URL_FIELD_ID);
    expect(firstProblemFieldId(null, "bad")).toBe(REVIEW_REWARD_FIELD_ID);
    expect(firstProblemFieldId(null, null)).toBeNull();
  });

  it("scrolls to the bad link and moves focus there", () => {
    const { url, save } = form();
    expect(document.activeElement).toBe(save);
    const scroll = vi.spyOn(url, "scrollIntoView");
    expect(revealField(document, firstProblemFieldId("bad", null))).toBe(true);
    expect(scroll).toHaveBeenCalledWith({ block: "center" });
    expect(document.activeElement).toBe(url);
  });

  it("does the same for the reward", () => {
    const { reward } = form();
    const scroll = vi.spyOn(reward, "scrollIntoView");
    expect(revealField(document, firstProblemFieldId(null, "bad"))).toBe(true);
    expect(scroll).toHaveBeenCalledWith({ block: "center" });
    expect(document.activeElement).toBe(reward);
  });

  it("leaves focus alone when there is nothing to show", () => {
    const { save } = form();
    expect(revealField(document, null)).toBe(false);
    expect(document.activeElement).toBe(save);
  });
});

describe("the page", () => {
  const src = readFileSync("src/routes/_authenticated/settings.reviews.tsx", "utf8");
  it("reveals the field when it blocks a save", () => {
    expect(src).toMatch(
      /setShowProblems\(true\);\s*revealField\(document, firstProblemFieldId\(urlProblem, rewardProblem\)\);\s*return;/,
    );
  });
  it("gives both fields the ids it looks for", () => {
    expect(src).toMatch(/id="review-url"/);
    expect(src).toMatch(/id=\{REVIEW_REWARD_FIELD_ID\}/);
  });
});
