import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const dir = "src/routes/_authenticated/";
const files: Record<string, number> = {
  "dna.tsx": 8,
  "concerns.tsx": 6,
  "profile.tsx": 4,
  "inventory.tsx": 5,
  "franchise.tsx": 5,
  "neighbors.tsx": 3,
  "waste-log.tsx": 2,
  "review.tsx": 1,
  "properties.$propertyId.boundary.tsx": 1,
};

describe("office save failures never show raw error text", () => {
  for (const [file, count] of Object.entries(files)) {
    it(`${file} wraps its save failures in readableError`, () => {
      const src = readFileSync(dir + file, "utf8");
      expect(src).toContain('from "@/lib/readable-error"');
      const wrapped = src.match(/toast\.error\(readableError\(e, i18n\.t\("common\.notSaved"\)\)\)/g) ?? [];
      expect(wrapped.length).toBe(count);
      const raw = src.match(/toast\.error\((\(e as Error\)|e)\.message\)/g) ?? [];
      // profile.tsx keeps the password-reset link raw (needs wording).
      expect(raw.length).toBe(file === "profile.tsx" ? 1 : 0);
    });
  }
});
