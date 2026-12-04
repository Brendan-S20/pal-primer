// #1174 item 3: step 5's dump-site form offers "Use my business address",
// filled from the business address the page already loads. It only fills the
// field; Save and "required" are unchanged.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { businessAddressForDumpSite } from "@/lib/setup-dump-site";

describe("businessAddressForDumpSite", () => {
  it("returns the trimmed business address", () => {
    expect(businessAddressForDumpSite("  12 Main St, Detroit, MI 48201 ")).toBe(
      "12 Main St, Detroit, MI 48201",
    );
  });
  it("offers nothing when no address is on file", () => {
    expect(businessAddressForDumpSite(null)).toBeNull();
    expect(businessAddressForDumpSite(undefined)).toBeNull();
    expect(businessAddressForDumpSite("   ")).toBeNull();
  });
});

describe("the dump-site step", () => {
  const src = readFileSync(
    join(import.meta.dirname, "..", "src/routes/_authenticated/setup.tsx"),
    "utf8",
  );
  const panel = src.slice(src.indexOf("function DumpSitePanel"), src.indexOf("// ── 6. Payouts"));
  it("shows the shortcut only with an address, fills the field, and does not save", () => {
    expect(panel).toContain("businessAddressForDumpSite(");
    expect(panel).toMatch(/\{businessAddress && \(/);
    expect(panel).toContain("onClick={() => setAddress(businessAddress)}");
    expect(panel).not.toMatch(/onClick=\{[^}]*mutate/);
  });
  it("still requires an address to save", () => {
    expect(panel).toContain("if (!address.trim())");
  });
});
