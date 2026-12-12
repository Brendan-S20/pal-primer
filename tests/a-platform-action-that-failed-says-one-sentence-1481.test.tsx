// @vitest-environment happy-dom
/* eslint-disable @typescript-eslint/no-explicit-any -- module mocks stand in for server-fn types */
// #1481: moderation, billing tiers, the deletion preview, the announcement
// send and every platform admin check show one plain sentence per case. The
// RPC's or the database's own text goes to the log only. Brendan approved the
// approach on Dec 11.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RAW = 'permission denied for function is_platform_admin (42501) on "public.organizations"';
const h = vi.hoisted(() => ({ preview: vi.fn() }));

vi.mock("@tanstack/react-start", async (importOriginal) => ({
  ...((await importOriginal()) as object),
  useServerFn: (f: any) => f,
}));
vi.mock("@/lib/account-deletion.functions", () => ({ previewAccountDeletion: h.preview }));

import {
  ACCESS_NOT_CHECKED,
  ANNOUNCEMENT_NOT_SENT,
  DELETION_ACCOUNT_FAILED,
  DELETION_PREVIEW_FAILED,
  PAGE_LOAD_FAILED,
  TIERS_NOT_UPDATED,
  accessNotChecked,
  plainOnFailure,
} from "@/lib/admin-load-error";
import {
  PHOTO_MODERATOR_ONLY,
  PHOTO_NOT_UPDATED,
  photoModerationSentence,
} from "@/lib/directory-photos.functions";
import {
  REVIEW_MODERATOR_ONLY,
  REVIEW_NOT_UPDATED,
  REVIEW_PICK_A_RULE,
  reviewModerationSentence,
} from "@/lib/directory-reviews.functions";
import { AccountDeletionCard } from "@/components/platform/AccountDeletionCard";

const read = (p: string) => readFileSync(join(__dirname, "..", p), "utf8");
const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("the admin check (assertAdmin, assertPlatformAdmin and friends)", () => {
  it("logs the RPC's text and returns the plain sentence", () => {
    const log = quiet();
    const err = accessNotChecked({ message: RAW, code: "42501" }, "platform-billing");
    expect(err.message).toBe("Your access could not be checked. Try again.");
    expect(log).toHaveBeenCalledWith("platform-billing: admin check failed", RAW);
  });

  it("is not reworded again by a load that wraps it", async () => {
    quiet();
    await expect(
      plainOnFailure("x", PAGE_LOAD_FAILED, async () => {
        throw accessNotChecked({ message: RAW }, "x");
      }),
    ).rejects.toThrow(new Error(ACCESS_NOT_CHECKED));
  });

  // Every is_platform_admin call in a server function. platform-directory
  // is Lin's file and is left to that change.
  const LEFT_TO_LIN = new Set(["platform-directory.functions.ts"]);
  const files = [
    ...readdirSync(join(__dirname, "..", "src/lib"))
      .filter((f) => f.endsWith(".functions.ts") && !LEFT_TO_LIN.has(f))
      .map((f) => `src/lib/${f}`),
    "src/lib/monitoring/test-error.functions.ts",
  ];
  it("no server function rethrows the check's own text", () => {
    const offenders: string[] = [];
    for (const f of files) {
      const src = read(f);
      if (/rpc\("is_platform_admin"[\s\S]{0,160}?throw new Error\(error\.message\)/.test(src)) {
        offenders.push(f);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("moderation, by case", () => {
  it("a photo: the deliberate 'not a moderator' RAISE gets its own sentence", () => {
    const log = quiet();
    const raise = { code: "42501", message: "Only a HoundStack moderator can approve or reject a photo" };
    expect(photoModerationSentence(raise)).toBe(PHOTO_MODERATOR_ONLY);
    expect(PHOTO_MODERATOR_ONLY).toBe("Only a HoundStack moderator can approve or reject a photo.");
    expect(log).toHaveBeenCalledWith("moderateDirectoryPhoto: rpc failed", "42501", raise.message);
  });

  it("a photo: internal RAISEs and anything else read as one plain line", () => {
    quiet();
    for (const e of [
      { code: "P0002", message: "no such photo" },
      { code: "22023", message: "approve or reject" },
      { code: "XX000", message: RAW },
      {},
    ]) {
      expect(photoModerationSentence(e)).toBe("That photo could not be updated. Try again.");
    }
  });

  it("a review: each deliberate RAISE by case, internals plain", () => {
    quiet();
    expect(reviewModerationSentence({ code: "42501", message: "x" })).toBe(REVIEW_MODERATOR_ONLY);
    expect(REVIEW_MODERATOR_ONLY).toBe("Only a HoundStack moderator can approve or reject a review.");
    expect(
      reviewModerationSentence({ code: "22023", message: "a rejection names one of the written rules" }),
    ).toBe(REVIEW_PICK_A_RULE);
    expect(reviewModerationSentence({ code: "P0002", message: "no such review" })).toBe(REVIEW_NOT_UPDATED);
    expect(REVIEW_NOT_UPDATED).toBe("That review could not be updated. Try again.");
  });

  it("the server functions throw the sentence, not error.message", () => {
    expect(read("src/lib/directory-photos.functions.ts")).toContain(
      'if (error) throw new Error(photoModerationSentence(error));',
    );
    expect(read("src/lib/directory-reviews.functions.ts")).toContain(
      'if (error) throw new Error(reviewModerationSentence(error));',
    );
  });

  it("the pages' toasts fall back to the plain line, never e.message", () => {
    for (const [file, fallback] of [
      ["src/routes/platform.directory-photos.tsx", "PHOTO_NOT_UPDATED"],
      ["src/routes/platform.directory-reviews.tsx", "REVIEW_NOT_UPDATED"],
    ]) {
      const src = read(file);
      expect(src).toContain(`toast.error(readableError(e, ${fallback}))`);
      expect(src).not.toContain('e instanceof Error ? e.message : "Failed"');
    }
  });
});

describe("billing tiers and the announcement send", () => {
  it("billing tiers: the RPC's text is logged, the sentence thrown", () => {
    const src = read("src/lib/platform-billing.functions.ts");
    const body = src.split("export const reassignAllBillingTiers")[1].split("export const")[0];
    expect(body).toContain("throw new Error(TIERS_NOT_UPDATED)");
    expect(body).not.toContain("throw new Error(error.message)");
    expect(TIERS_NOT_UPDATED).toBe("Billing tiers could not be updated. Try again.");
  });

  it("announcement: the pending read logs and throws the sentence; the toast says only that", () => {
    expect(read("src/lib/announcement-emails.server.ts")).not.toContain(
      "throw new Error(error.message)",
    );
    const page = read("src/routes/platform.announcements.tsx");
    expect(page).toContain("ANNOUNCEMENT_NOT_SENT");
    expect(page).not.toContain('toast.error(e?.message ?? "Failed")');
    expect(ANNOUNCEMENT_NOT_SENT).toBe("The announcement could not be sent. Try again.");
  });
});

describe("the deletion preview card", () => {
  const press = async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(AccountDeletionCard)));
    const button = [...host.querySelectorAll("button")].find((b) =>
      /dry run/i.test(b.textContent ?? ""),
    )!;
    await act(async () => button.click());
    return host.textContent ?? "";
  };

  it("a failed preview shows one sentence and none of the database's text", async () => {
    const log = quiet();
    h.preview.mockRejectedValue(new Error(RAW));
    const text = await press();
    expect(text).toContain(DELETION_PREVIEW_FAILED);
    expect(text).not.toContain("is_platform_admin");
    expect(text).not.toContain("42501");
    expect(log).toHaveBeenCalled();
  });

  it("a failed admin check says so", async () => {
    quiet();
    h.preview.mockRejectedValue(new Error(ACCESS_NOT_CHECKED));
    expect(await press()).toContain(ACCESS_NOT_CHECKED);
  });

  it("one account that could not be counted says so without its error text", async () => {
    h.preview.mockResolvedValue({
      report: {
        enabled: false,
        accounts: 1,
        recordsToDelete: 0,
        recordsKept: 0,
        earliestDeleteAfter: null,
        deployedOnIsHypothetical: false,
        deployedOn: "2026-12-01",
        perAccount: [
          {
            organizationId: "org-1",
            reason: "canceled",
            deleteAfter: "2027-01-01T00:00:00Z",
            error: `avatars/org-1: ${RAW}`,
          },
        ],
      },
      recentPurges: [],
      keptConsents: [],
    });
    const text = await press();
    expect(text).toContain(DELETION_ACCOUNT_FAILED);
    expect(text).not.toContain("is_platform_admin");
    expect(text).not.toContain("avatars/");
  });
});
