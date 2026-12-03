// Guided setup shows the completion-photo rule and lets the owner choose it (#1151).
// Default stays the #915 one: ON with any pet waste, OFF for walking/sitting/
// grooming/training only. An owner's pick is saved and never moved by a later
// change of services.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { setupCompletionPhotoChoice } from "@/lib/new-business-defaults";

const updates: Array<Record<string, unknown>> = [];
vi.mock("@/lib/org-write.server", () => ({
  updateOwnOrg: async (_s: unknown, _id: string, patch: Record<string, unknown>) => {
    updates.push(patch);
  },
}));

const fresh = { stored: true, savedLines: ["pet_waste"], alreadyDone: false, typed: null };

describe("setup preselects the rule by the services ticked", () => {
  it("a scooper preselects ON, and writes nothing untouched", () => {
    const r = setupCompletionPhotoChoice({ ...fresh, lines: ["pet_waste"] });
    expect(r).toEqual({ value: true, write: null });
  });
  it("mixed with pet waste stays ON", () => {
    expect(
      setupCompletionPhotoChoice({ ...fresh, lines: ["pet_waste", "dog_walking"] }).value,
    ).toBe(true);
  });
  it("walking only preselects OFF", () => {
    const r = setupCompletionPhotoChoice({ ...fresh, lines: ["dog_walking"] });
    expect(r).toEqual({ value: false, write: null });
  });
  it("an unread stored value falls back to the lines' default", () => {
    const r = setupCompletionPhotoChoice({ ...fresh, stored: undefined, lines: ["training"] });
    expect(r.value).toBe(false);
  });
  it("a saved value the owner already chose is kept when lines change", () => {
    // Stored OFF while the saved lines' default is ON: the owner chose it.
    const r = setupCompletionPhotoChoice({ ...fresh, stored: false, lines: ["pet_waste"] });
    expect(r.value).toBe(false);
  });
  it("an org reopening a finished setup keeps its value", () => {
    const on = setupCompletionPhotoChoice({
      ...fresh,
      alreadyDone: true,
      savedLines: ["dog_walking"],
      stored: true,
      lines: ["dog_walking"],
    });
    expect(on.value).toBe(true);
    expect(on.write).toBeNull();
  });
});

describe("the owner's choice is saved and survives a service-line change", () => {
  it("a pick is written even when it equals the stored value", () => {
    const r = setupCompletionPhotoChoice({ ...fresh, lines: ["dog_walking"], typed: true });
    expect(r).toEqual({ value: true, write: true });
  });
  it("the server never moves a value the owner set when lines change", async () => {
    const { followNewBusinessPhotoDefault } = await import("@/lib/new-business-defaults.server");
    updates.length = 0;
    const db = (required: boolean) =>
      ({
        from: (t: string) => {
          const q: Record<string, unknown> = {};
          for (const m of ["select", "eq", "limit"]) q[m] = () => q;
          q.maybeSingle = async () => ({
            data: { require_completion_photo: required, contact_address: null },
            error: null,
          });
          q.then = (res: (v: unknown) => unknown) =>
            Promise.resolve({ data: t === "visits" ? [] : null, error: null }).then(res);
          return q;
        },
      }) as never;
    // Owner turned it OFF on a scooper business, then ticks walking only.
    // The default for {pet_waste} is ON, stored is OFF: owner-chose, no write.
    const a = await followNewBusinessPhotoDefault(db(false), "o", ["pet_waste"], ["dog_walking"]);
    expect(a).toEqual({ written: false, why: "owner-chose" });
    // Owner kept ON on a scooper business and moves to walking: that is still a
    // default move on the server, which is why setup writes the pick AFTER the
    // lines (next test).
    expect(updates).toEqual([]);
  });
  it("setup writes the pick after the lines, so it wins", () => {
    const src = readFileSync(join(__dirname, "..", "src/routes/_authenticated/setup.tsx"), "utf8");
    const lines = src.indexOf("await saveLinesFn(");
    const photo = src.indexOf("await savePhotoFn(");
    expect(lines).toBeGreaterThan(0);
    expect(photo).toBeGreaterThan(lines);
    expect(src).toContain("Require a completion photo to finish a visit");
    expect(src).toContain('to="/settings/business"');
  });
});
