import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { readableError } from "@/lib/readable-error";

/**
 * #1320 (Schedule half). A failed save on the Schedule toasted `e.message`
 * as it came back, so a validator's issue list reached the office as
 * brackets and field paths. And every move that reported a clash showed the
 * same clash warning twice, once on each side of `warnLessonClashes`.
 */

const SCHEDULE_FILES = [
  "src/routes/_authenticated/routes.tsx",
  "src/components/VisitDetailDrawer.tsx",
  "src/components/routes/AutoRoutingPanel.tsx",
  "src/components/routes/StaffRoutingDialog.tsx",
  "src/components/routes/GroupWalksPanel.tsx",
];

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");

/** A toast whose whole text is a raw error message. */
const RAW_TOAST =
  /toast\.error\(\s*(?:\(\s*\w+ as Error\s*\)|\w+\??)\.message\b|toast\.error\(\s*\w+ instanceof Error \? \w+\.message/;

describe("a Schedule save that fails says it was not saved", () => {
  it.each(SCHEDULE_FILES)("%s never toasts a raw error message", (file) => {
    const offenders = read(file)
      .split("\n")
      .map((line, i) => ({ line: line.trim(), at: i + 1 }))
      .filter(({ line }) => RAW_TOAST.test(line));
    expect(offenders).toEqual([]);
  });

  it("a validator's issue list becomes the existing 'not saved' line", () => {
    const issues = JSON.stringify([{ code: "invalid_type", path: ["visitId"], message: "Required" }]);
    expect(readableError(new Error(issues), "That didn't save. Try again in a minute.")).toBe(
      "That didn't save. Try again in a minute.",
    );
  });

  it("a refusal written in words is still shown as it is", () => {
    expect(readableError(new Error("That visit is already invoiced."), "x")).toBe(
      "That visit is already invoiced.",
    );
  });
});

describe("a clash is warned about once", () => {
  it.each(["src/routes/_authenticated/routes.tsx", "src/components/VisitDetailDrawer.tsx"])(
    "%s shows each clash warning once per move",
    (file) => {
      const lines = read(file).split("\n").map((l) => l.trim());
      lines.forEach((line, i) => {
        if (line !== "warnLessonClashes(r);") return;
        const around = [lines[i - 1], lines[i + 1]].filter(
          (l) => l === "if (r.clash) toast.warning(r.clash);",
        );
        expect(around.length, `${file}:${i + 1}`).toBeLessThanOrEqual(1);
      });
    },
  );
});
