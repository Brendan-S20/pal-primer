/**
 * findSilentlyClippedText trusts a clipping box's "…" only where it is drawn.
 *
 * #1369 taught the rule that `text-overflow` does not inherit: a <span> inside
 * a `truncate` button reads "clip" from its own computed style, yet the
 * button draws the "…" across it (My Day's offline banner at 390). The first
 * version of that skip trusted the box for EVERY descendant, which also
 * silenced the case the rule was written for: a flex container with
 * `text-overflow: ellipsis` draws nothing for a flex item that runs past it,
 * so the item is cut with no sign it was.
 *
 * Measured on fixed markup, not a page, so it pins the rule itself and needs
 * no stub or server.
 */
import { expect, test } from "@playwright/test";
import { findSilentlyClippedText } from "./rules";

const LONG = "Pickup at the side gate, code 4417, dog is shy with strangers";
const CLIP = "width:160px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis";

const fixture = (body: string) =>
  `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0;font:16px system-ui">${body}</body>`;

test.use({ viewport: { width: 390, height: 800 } });

test("a span inside a box that draws the ellipsis is not reported", async ({ page }) => {
  await page.setContent(
    fixture(`<button style="${CLIP};display:block"><span>${LONG}</span></button>`),
  );
  expect(await findSilentlyClippedText(page)).toEqual([]);
});

test("a flex item running past a flex container with an ellipsis is reported", async ({ page }) => {
  await page.setContent(
    fixture(`<div style="${CLIP};display:flex"><span style="flex:none">${LONG}</span></div>`),
  );
  const found = await findSilentlyClippedText(page);
  expect(found).toHaveLength(1);
  expect(found[0]).toContain("runs");
  expect(found[0]).toContain("past the clip");
});
