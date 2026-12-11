import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Error text from the database or a mail/SMS provider can quote the row, the
// recipient or the address. These logs print only the error's tag.
const PINNED: [string, string[]][] = [
  ["activity.server.ts", ["activity_log insert failed:"]],
  ["campaigns.server.ts", ["campaign recipient update failed"]],
  ["client-sms-consent.server.ts", ["opt-in confirmation text not sent"]],
  ["clients.functions.ts", ["office note on new client failed", "welcome email failed"]],
  ["delete-account.functions.ts", ["account deletion: identity anonymisation failed"]],
  ["digest.server.ts", ["digest enqueue failed"]],
  [
    "field-notify.server.ts",
    [
      "[field-notify] route change not told",
      "[field-notify] access change not told",
      "[field-notify] skip not told",
      "[field-notify] collection not told",
    ],
  ],
  ["gate-reply.server.ts", ["DNE notification failed"]],
  [
    "geocode.server.ts",
    [
      "[geocode] geocodio network error; falling back to Nominatim:",
      "[geocode] geocodio batch of ${addresses.length}: network error; falling back to Nominatim:",
      "[geocode] network error for address",
      "[geocode] invalid JSON from Nominatim for address",
    ],
  ],
  [
    "imports.functions.ts",
    [
      "import: batch geocode failed; geocoding row by row",
      "import: property create failed",
      "import: pet create failed",
      "import: plan note failed",
    ],
  ],
  ["invite-email.server.ts", ["invite email failed"]],
  ["invoice-reconcile.server.ts", ["receipt email failed"]],
  ["lead-notify.server.ts", ["new lead notification failed", "repeat lead notification failed"]],
  [
    "my-day.functions.ts",
    ["visit-completed email failed", "auto review SMS failed", "auto review request failed"],
  ],
  ["notify-center.server.ts", ["notifyUsers insert failed", "notifyUsers push failed"]],
  [
    "portal-change-fees.server.ts",
    [
      "portal change fee: could not record attempt",
      "portal change fee: could not begin",
      "portal change fee: could not read business",
      "portal change fee: could not read client",
      "portal change fee: could not prepare",
    ],
  ],
  ["quotes.functions.ts", ["quote response notification failed", "quote response activity failed"]],
  ["receptionist-booking-store.server.ts", ["[receptionist] office notification failed"]],
  [
    "setup-notify.server.ts",
    [
      "setup notification email failed for org ${e.orgId}; the purchase stands",
      "setup notification in-app failed for org ${e.orgId}; the purchase stands",
    ],
  ],
  ["signup-contact.server.ts", ["office phone not copied to the owner"]],
  ["signup.functions.ts", ["signup lead write failed"]],
  ["sit-notify.server.ts", ["[sit-notify] missed medication not told"]],
  ["sit-report.server.ts", ["missed medication email failed", "stay summary email failed"]],
  ["stay-notify.server.ts", ["stay confirmation email failed", "stay ending email failed"]],
  [
    "twilio-provisioning.server.ts",
    [
      "texting approval notice failed",
      "texting rejection email failed",
      "texting rejection notice failed",
    ],
  ],
  ["users.functions.ts", ["teammate-joined notification failed"]],
  ["visit-reminders.server.ts", ["visit reminder failed"]],
  [
    "walk-notify.server.ts",
    [
      "walk-not-done email failed",
      "missed-walk email failed",
      "missed-walk emails failed",
      "walk schedule email failed",
      "walk-canceled email failed",
      "walk-canceled emails failed",
      "walk plan email failed",
    ],
  ],
  ["weather.functions.ts", ["weather reschedule email failed for visit"]],
];

function callsWithLabel(src: string, label: string): string[] {
  const calls: string[] = [];
  const re = /console\.(?:error|warn)\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let depth = 1;
    let j = re.lastIndex;
    while (depth > 0 && j < src.length) {
      if (src[j] === "(") depth++;
      else if (src[j] === ")") depth--;
      j++;
    }
    const call = src.slice(re.lastIndex, j - 1);
    // A fixed reason code (not an error object) is fine to print.
    if (call.includes(label) && !call.includes("result.reason")) calls.push(call);
  }
  return calls;
}

describe("server logs print an error tag, not the raw error", () => {
  for (const [file, labels] of PINNED) {
    const src = readFileSync(join(__dirname, "..", "src", "lib", file), "utf8");
    for (const label of labels) {
      it(`${file}: "${label}"`, () => {
        const calls = callsWithLabel(src, label);
        expect(calls.length).toBeGreaterThan(0);
        for (const call of calls) {
          expect(call).toContain("errorTag(");
          expect(call).not.toMatch(/\.(message|details|hint)\b/);
        }
      });
    }
  }

  it("geocode.server.ts logs no address, query or response body", () => {
    const src = readFileSync(join(__dirname, "..", "src", "lib", "geocode.server.ts"), "utf8");
    const re = /console\.(?:error|warn)\(/g;
    let m: RegExpExecArray | null;
    let seen = 0;
    while ((m = re.exec(src))) {
      let depth = 1;
      let j = re.lastIndex;
      while (depth > 0 && j < src.length) {
        if (src[j] === "(") depth++;
        else if (src[j] === ")") depth--;
        j++;
      }
      const call = src.slice(re.lastIndex, j - 1);
      seen++;
      expect(call).not.toMatch(/\$\{\s*(address|addr|formatted|body|text|query|q)\b/);
      expect(call).not.toMatch(/\bredact\(/);
    }
    expect(seen).toBeGreaterThan(0);
  });
});
