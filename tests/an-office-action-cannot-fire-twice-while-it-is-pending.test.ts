// A button that starts a mutation stayed enabled while that mutation was in
// flight, so a second tap sent it again (a second delete/void answered with a
// spurious error toast, a second walk-mode answer queued behind the first).
// Each now disables on its own mutation's isPending, with the labels it had.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (f: string) => readFileSync(`src/routes/_authenticated/${f}`, "utf8");

// The element that holds the mutate call must also carry `disabled={<m>.isPending}`.
const cases: Array<[string, string, string]> = [
  ["concerns.tsx", "Reopen", 'status: "in_progress" })}'],
  ["settings.blackouts.tsx", "Remove", "delMut.mutate(b.id)"],
  ["settings.promotions.tsx", "delete promo", "del.mutate(p.id)"],
  ["settings.promotions.tsx", "void gift card", "voidM.mutate(c.id)"],
  ["waste-log.tsx", "delete a dump", "delMut.mutate(m.id)"],
  ["settings.users.tsx", "deactivate", "toggleActive.mutate("],
  ["neighbors.tsx", "left flyer", 'answer("contacted")'],
  ["neighbors.tsx", "interested", 'answer("interested")'],
  ["neighbors.tsx", "passed", 'answer("not_interested")'],
];
const guard: Record<string, RegExp> = {
  "concerns.tsx": /disabled=\{mut\.isPending\}/,
  "settings.blackouts.tsx": /disabled=\{delMut\.isPending\}/,
  "waste-log.tsx": /disabled=\{delMut\.isPending\}/,
  "settings.users.tsx": /disabled=\{toggleActive\.isPending\}/,
  "neighbors.tsx": /disabled=\{update\.isPending\}/,
};

function openingTagBefore(src: string, at: number) {
  const start = Math.max(src.lastIndexOf("<Button", at), src.lastIndexOf("<button", at));
  return src.slice(start, at);
}

describe("an office action cannot fire twice while it is pending", () => {
  it.each(cases)("%s: %s", (file, _what, call) => {
    const src = read(file);
    const at = src.indexOf(call);
    expect(at, `${call} in ${file}`).toBeGreaterThan(-1);
    const tag = openingTagBefore(src, at + call.length);
    const re =
      guard[file] ??
      (call.startsWith("del.") ? /disabled=\{del\.isPending\}/ : /disabled=\{voidM\.isPending\}/);
    expect(tag).toMatch(re);
  });
});
