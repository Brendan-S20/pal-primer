// A failure log on a path that handles customer email addresses carries a
// label and an error CODE (errorTag), never the error's text, a whole error
// object or a stack: a database or provider message can quote the address it
// failed on. Webhook handlers (routes/api/public/hooks) are outside this
// guard on purpose.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "src");
const files = [
  ...readdirSync(join(ROOT, "lib"))
    .filter((f) => /^portal.*\.tsx?$/.test(f))
    .map((f) => join(ROOT, "lib", f)),
  ...readdirSync(join(ROOT, "routes", "api", "public"), { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith(".ts"))
    .map((d) => join(ROOT, "routes", "api", "public", d.name)),
];

/** The text of every console.error / console.warn call, parens balanced. */
function logCalls(src: string): string[] {
  const out: string[] = [];
  const re = /console\.(?:error|warn)\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let depth = 1;
    let i = re.lastIndex;
    while (i < src.length && depth > 0) {
      if (src[i] === "(") depth++;
      else if (src[i] === ")") depth--;
      i++;
    }
    out.push(src.slice(m.index, i));
  }
  return out;
}

describe("failure logs hold a code, not an error's text (guard)", () => {
  it("reads the files it guards", () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it.each(files.map((f) => [f.slice(ROOT.length + 1), f]))("%s", (_name, f) => {
    const bad = logCalls(readFileSync(f, "utf8")).filter(
      (c) =>
        /\.message\b/.test(c) ||
        /,\s*(?:e|err|error|\w*Err|\w*Error)\s*[,)]/.test(c) ||
        /\.stack\b/.test(c),
    );
    expect(bad).toEqual([]);
  });
});
