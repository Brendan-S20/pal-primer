// #1230 item 2: Settings → Invoicing explained the send chips as
// "Scheduled to send {date}" and "Sent {date}", which a new owner read as
// unfilled template text. The help now names the chip and says it carries a
// day. The token placeholders on Reviews ({name}, {link}) are real tokens the
// owner types, so this only covers the invoicing page.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const src = readFileSync("src/routes/_authenticated/settings.invoicing.tsx", "utf8");

describe("Invoicing settings help (#1230 item 2)", () => {
  it("shows no {date} placeholder", () => {
    expect(src).not.toContain('{"{date}"}');
    expect(src).not.toMatch(/\{date\}/);
  });

  it("still names both chips and says each carries a day", () => {
    expect(src).toMatch(/Scheduled to send<\/span> chip with the\s+day it will go out\./);
    expect(src).toMatch(/Sent<\/span> chip with the day it went\s+out\./);
  });
});
