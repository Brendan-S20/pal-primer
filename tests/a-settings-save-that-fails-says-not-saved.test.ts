import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { readableError } from "@/lib/readable-error";

/**
 * #1331 (Settings, Team, Campaigns, Training, Expenses, Agreements). A failed
 * save toasted `e.message` as it came back, so a validator's issue list
 * reached the owner as brackets and field paths. Each save now goes through
 * readableError with the existing "not saved" line, or the fallback the call
 * already had.
 */

const FILES = [
  "src/routes/_authenticated/settings.ai-receptionist.tsx",
  "src/routes/_authenticated/settings.ai.tsx",
  "src/routes/_authenticated/settings.automation.tsx",
  "src/routes/_authenticated/settings.billing.tsx",
  "src/routes/_authenticated/settings.business.tsx",
  "src/routes/_authenticated/settings.deep-clean.tsx",
  "src/routes/_authenticated/settings.directory.tsx",
  "src/routes/_authenticated/settings.emails.tsx",
  "src/routes/_authenticated/settings.invoicing.tsx",
  "src/routes/_authenticated/settings.online-signup.tsx",
  "src/routes/_authenticated/settings.promotions.tsx",
  "src/routes/_authenticated/settings.scheduling.tsx",
  "src/routes/_authenticated/settings.services.tsx",
  "src/routes/_authenticated/settings.skip-rules.tsx",
  "src/routes/_authenticated/settings.sms.tsx",
  "src/routes/_authenticated/settings.users.tsx",
  "src/routes/_authenticated/settings.zones.tsx",
  "src/routes/_authenticated/expenses.tsx",
  "src/components/settings/AccountTextsCard.tsx",
  "src/components/settings/AddonsCatalog.tsx",
  "src/components/settings/AgreementsSettings.tsx",
  "src/components/settings/BusinessDetailsCards.tsx",
  "src/components/settings/ClientPortalCards.tsx",
  "src/components/settings/CountryCard.tsx",
  "src/components/settings/HolidayDatesCard.tsx",
  "src/components/settings/PortalBookingCard.tsx",
  "src/components/settings/PortalChangePolicyCard.tsx",
  "src/components/settings/StaffSkills.tsx",
  "src/components/settings/StayDepositCard.tsx",
  "src/components/settings/TrainingPackagesCard.tsx",
  "src/components/settings/TrainingSessionRulesCard.tsx",
  "src/components/settings/TrainingSkillsCard.tsx",
  "src/components/settings/VaccineSettings.tsx",
  "src/components/settings/VaccineStartRuleSettings.tsx",
  "src/components/settings/WalkerDogCap.tsx",
  "src/components/settings/WeeklyDigestCard.tsx",
  "src/components/campaigns/CampaignEditor.tsx",
  "src/components/training/LessonSessionUse.tsx",
];

/**
 * Calls in these files that are not saves, so "not saved" would be the wrong
 * words: a status check, previews, a test, sends, a refresh. They keep their
 * message, keyed by the mutation they belong to.
 */
const NOT_SAVES = new Set([
  "src/routes/_authenticated/settings.sms.tsx#check",
  "src/routes/_authenticated/settings.ai.tsx#testMut",
  "src/routes/_authenticated/settings.billing.tsx#refresh",
  "src/components/settings/WeeklyDigestCard.tsx#preview",
  "src/components/settings/WeeklyDigestCard.tsx#send",
  "src/components/campaigns/CampaignEditor.tsx#previewM",
  "src/components/campaigns/CampaignEditor.tsx#sendM",
]);

/** Stripe's own card error is written for the cardholder. */
const STRIPE_CARD_ERROR = 'toast.error(error.message ?? "Couldn\'t save the card");';

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");

/** A toast whose whole text is a raw error message. */
const RAW_TOAST =
  /toast\.error\(\s*(?:\(\s*\w+ as \w+\s*\)|\w+\??)\.message\b|toast\.error\(\s*\w+ instanceof Error \? \w+\.message/;

const MUTATION = /const (\w+) = useMutation\(/;

describe("a Settings save that fails says it was not saved", () => {
  it.each(FILES)("%s never toasts a raw error message on a save", (file) => {
    let owner = "";
    const offenders: string[] = [];
    read(file)
      .split("\n")
      .forEach((raw, i) => {
        const line = raw.trim();
        const m = MUTATION.exec(line);
        if (m) owner = m[1];
        if (!RAW_TOAST.test(line) || line === STRIPE_CARD_ERROR) return;
        if (NOT_SAVES.has(`${file}#${owner}`)) return;
        offenders.push(`${i + 1}: ${line}`);
      });
    expect(offenders).toEqual([]);
  });

  it("a campaign draft that fails to save shows the readable line, not the raw message", () => {
    const src = read("src/components/campaigns/CampaignEditor.tsx");
    expect(src).not.toMatch(/\(saveM\.error as Error\)\.message/);
    expect(src).toContain('readableError(saveM.error, i18n.t("common.notSaved"))');
  });

  it("a validator's issue list becomes the existing 'not saved' line", () => {
    const issues = JSON.stringify([
      { code: "invalid_type", path: ["rateCents"], message: "Required" },
    ]);
    expect(readableError(new Error(issues), "That didn't save. Try again in a minute.")).toBe(
      "That didn't save. Try again in a minute.",
    );
  });

  it("#1380: the New add-on validator error becomes the 'not saved' line", () => {
    const issues = JSON.stringify([
      {
        code: "too_small",
        minimum: 1,
        type: "string",
        inclusive: true,
        exact: false,
        message: "String must contain at least 1 character(s)",
        path: ["id"],
      },
    ]);
    const shown = readableError(new Error(issues), "That didn't save. Try again in a minute.");
    expect(shown).toBe("That didn't save. Try again in a minute.");
    expect(shown).not.toMatch(/[[\]{}]|too_small|path/);
  });

  it("a refusal written in words is still shown as it is", () => {
    expect(readableError(new Error("That promo code is already in use."), "x")).toBe(
      "That promo code is already in use.",
    );
  });
});
