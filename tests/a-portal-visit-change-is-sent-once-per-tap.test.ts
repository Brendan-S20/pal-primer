import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A customer's skip, reschedule or withdraw on the portal's Visits page went
 * out once per tap. The confirm buttons were disabled only while a late fee
 * waited for its tick, never while the request was in flight, so a double
 * tap sent the change twice: two toasts, and with a late fee, two begins of
 * one fee racing each other (#733). Each button now stays disabled until the
 * server answers, with the same words as before.
 */

const root = resolve(__dirname, "..");
const ui = readFileSync(resolve(root, "src/lib/portal-ui.tsx"), "utf8");
const visits = readFileSync(resolve(root, "src/routes/portal.$slug.$token.visits.tsx"), "utf8");

/** The opening <Button …> tag and its body up to `</Button>` that holds `marker`. */
function buttonAround(src: string, marker: string): string {
  const at = src.indexOf(marker);
  expect(at, `marker not found: ${marker}`).toBeGreaterThan(-1);
  const open = src.lastIndexOf("<Button", at);
  const close = src.indexOf("</Button>", at);
  return src.slice(open, close);
}

const buttons: Array<[string, string]> = [
  ["reschedule confirm", "await onReschedule(newDate"],
  ["skip confirm", "await onSkip(reason"],
  ["withdraw a waiting request", "onWithdraw(pending.id)"],
];

describe("a portal visit change is sent once per tap", () => {
  it.each(buttons)("the %s button is disabled while its request is in flight", (_name, marker) => {
    const tag = buttonAround(ui, marker);
    expect(tag).toMatch(/disabled=\{[^}]*\bsending\b[^}]*\}/);
    // Set before the request goes, cleared whatever the answer.
    expect(tag.indexOf("setSending(true)")).toBeGreaterThan(-1);
    expect(tag.indexOf("setSending(true)")).toBeLessThan(tag.indexOf(marker));
    expect(tag).toMatch(/finally\s*\{\s*setSending\(false\);?\s*\}/);
  });

  it("the Visits page hands the row a withdraw it can wait for", () => {
    expect(visits).toContain(
      "onWithdraw={(requestId) => withdrawChangeMut.mutateAsync(requestId)}",
    );
    expect(visits).not.toContain("withdrawChangeMut.mutate(requestId)");
  });

  it("the labels are the ones the customer already sees", () => {
    for (const label of [
      '"Request reschedule to" : "Confirm reschedule to"',
      '"Request skip" : "Confirm skip"',
      "{PORTAL_CHANGE_COPY.withdraw}",
    ]) {
      expect(ui).toContain(label);
    }
  });
});
