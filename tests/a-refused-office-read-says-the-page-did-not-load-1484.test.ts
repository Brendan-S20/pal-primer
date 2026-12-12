import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { READ_NOT_LOADED, readRefused } from "@/lib/error-tag";
import { readableError } from "@/lib/readable-error";
import { serverErrorMessage } from "@/lib/server-outcome";

const NOT_LOADED = "This page didn't load. Check your connection and try again.";

describe("readRefused (#1484)", () => {
  it.each([
    ['permission denied for table "clients"', "42501"],
    ["canceling statement due to statement timeout", "57014"],
    ["column clients.nope does not exist", "42703"],
    ["", "PGRST000"],
  ])("keeps %j off the screen and logs the code only", (message, code) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const err = readRefused({ message, code }, "listClients");
    expect(err.message).toBe(READ_NOT_LOADED);
    expect(readableError(err, NOT_LOADED)).toBe(NOT_LOADED);
    expect(serverErrorMessage(err, { fallback: NOT_LOADED })).toBe(NOT_LOADED);
    expect(log.mock.calls).toEqual([["listClients: read refused", code]]);
    log.mockRestore();
  });

  it("keeps a sentence the product raised itself", () => {
    const err = readRefused({ message: "Your plan does not include this report." }, "getReport");
    expect(err.message).toBe("Your plan does not include this report.");
  });

  it("leaves no database text rethrown by the office reads it covers", () => {
    for (const file of ["dna", "stations", "analytics", "referrals", "walk-groups"]) {
      const source = readFileSync(`src/lib/${file}.functions.ts`, "utf8");
      expect(source, file).toContain("readRefused(");
    }
    const analytics = readFileSync("src/lib/analytics.functions.ts", "utf8");
    expect(analytics).not.toContain("throw new Error(error.message)");
  });
});
