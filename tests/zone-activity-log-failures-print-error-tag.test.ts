import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The activity row for a zone change carries the property and, for a map pin,
// its street. A failed insert's error text can quote that row, so the log
// prints only the error's tag.
const PINNED: [string, string][] = [
  ["properties.functions.ts", "[geocode] zone activity log failed"],
  ["zones-redetect.server.ts", "[zones] reassignment activity log failed"],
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
    if (call.includes(label)) calls.push(call);
  }
  return calls;
}

describe("zone activity log failures print an error tag", () => {
  for (const [file, label] of PINNED) {
    it(`${file}: "${label}"`, () => {
      const src = readFileSync(join(__dirname, "..", "src", "lib", file), "utf8");
      const calls = callsWithLabel(src, label);
      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) {
        expect(call).toContain("errorTag(");
        expect(call).not.toMatch(/\.(message|details|hint)\b/);
      }
    });
  }
});
