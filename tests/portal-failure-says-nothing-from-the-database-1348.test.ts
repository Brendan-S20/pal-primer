// #1348: a portal customer never reads database text. Every database failure
// on a portal path throws one sentence; the real error goes to the log.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PORTAL_FALLBACK_MESSAGE,
  portalFailure,
  portalRead,
  portalRefusal,
} from "@/lib/portal-error";
import { portalChangeError } from "@/lib/portal.functions";
import { oneOffRefusalMessage } from "@/lib/one-off-booking";
import { recleanRefusalMessage } from "@/lib/reclean";

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const RAW = 'new row violates row-level security policy for table "clients" (SQLSTATE 42501)';

afterEach(() => vi.restoreAllMocks());

describe("portal failure sentence", () => {
  it("is the approved wording, exactly", () => {
    expect(PORTAL_FALLBACK_MESSAGE).toBe(
      "We couldn't finish that. Try again in a minute, or reply to any of our texts or emails.",
    );
  });

  it("hides the database text from the customer and logs only its code", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const e = portalFailure({ code: "42501", message: RAW });
    expect(e.message).toBe(PORTAL_FALLBACK_MESSAGE);
    expect(e.message).not.toContain("row-level");
    expect(log).toHaveBeenCalledWith("portal database error", "42501");
  });

  it("hides the text a shared paging helper throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { fetchAllPages } = await import("@/lib/supabase-paging.server");
    const failing = fetchAllPages(async () => ({ data: null, error: { message: RAW } }));
    await expect(portalRead(failing)).rejects.toThrow(PORTAL_FALLBACK_MESSAGE);
    await expect(portalRead(Promise.resolve([1]))).resolves.toEqual([1]);
  });

  it("keeps a refusal the product worded, and hides one it did not", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(portalRefusal({ message: "date_in_past" }, oneOffRefusalMessage).message).toBe(
      "That day has already passed. Please pick another.",
    );
    expect(portalRefusal({ message: "reclean_window_closed" }, recleanRefusalMessage).message).toBe(
      "The re-clean window for this visit has closed. You can still report a concern.",
    );
    expect(portalRefusal({ message: "FEE_NOT_ACCEPTED: 500" }, portalChangeError).message).toMatch(
      /^The fee for this change has changed/,
    );
    for (const map of [oneOffRefusalMessage, recleanRefusalMessage, portalChangeError]) {
      expect(portalRefusal({ message: RAW }, map).message).toBe(PORTAL_FALLBACK_MESSAGE);
    }
  });
});

describe("portal server files", () => {
  const files = [
    "src/lib/portal.functions.ts",
    "src/lib/portal-auth.server.ts",
    "src/lib/portal-access.functions.ts",
    "src/lib/portal-groom-reports.functions.ts",
    "src/lib/portal-vaccines.functions.ts",
    "src/lib/portal-stays.functions.ts",
    "src/lib/portal-visit-photos.server.ts",
    "src/lib/training-portal.server.ts",
    "src/lib/portal-groom.server.ts",
    "src/lib/portal-training.functions.ts",
    "src/lib/portal-agreements.server.ts",
  ];
  it.each(files)("%s never throws a database message", (file) => {
    const src = read(file);
    expect(src).not.toMatch(/throw new Error\(\s*\w+(\.\w+)*\.message\s*\)/);
    // A template that carries the database text to the customer.
    expect(src).not.toMatch(/throw new Error\(`[^`]*\$\{\s*\w+(\.\w+)*\.message/);
    // A `must(...)` helper rethrows a result's error; it has to throw the sentence.
    const helper = src.match(/function must\b[\s\S]*?\n}/);
    if (helper) expect(helper[0]).toContain("portalFailure(");
    expect(src).not.toMatch(
      /throw new Error\(\s*(portalChangeError|recleanRefusalMessage|oneOffRefusalMessage)\(\s*\w+\.message/,
    ); // fetchAllPages throws the database text itself; a portal call wraps it.
    expect(src).not.toMatch(/(?<!portalRead\(\s*)\bfetchAllPages\w*\s*(<[^>(]*>)?\s*\(/);
  });
});
