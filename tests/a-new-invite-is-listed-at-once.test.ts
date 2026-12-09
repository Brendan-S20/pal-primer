import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { withSentInvite, type InviteListRow } from "@/lib/invite-list-cache";

// #1271 item 2: Settings -> Team did not list a just-sent invite until reload.

const row = (over: Partial<InviteListRow> = {}): InviteListRow => ({
  id: "a",
  email: "tech@example.com",
  role: "tech",
  status: "pending",
  created_at: "2026-12-09T12:00:00.000Z",
  expires_at: "2026-12-23T12:00:00.000Z",
  accepted_at: null,
  invitee_name: null,
  link: "https://app.example/invite/x",
  ...over,
});

describe("withSentInvite", () => {
  it("makes a list out of nothing, so the section can draw before the first read", () => {
    expect(withSentInvite(undefined, row()).invites).toEqual([row()]);
  });

  it("puts the new invite first and keeps every other row", () => {
    const old = { invites: [row({ id: "b" }), row({ id: "c", status: "accepted" })] };
    expect(withSentInvite(old, row()).invites.map((i) => i.id)).toEqual(["a", "b", "c"]);
  });

  it("replaces a row with the same id instead of listing it twice (a resend)", () => {
    const old = { invites: [row({ expires_at: "2026-12-10T00:00:00.000Z" })] };
    const out = withSentInvite(old, row());
    expect(out.invites).toHaveLength(1);
    expect(out.invites[0].expires_at).toBe("2026-12-23T12:00:00.000Z");
  });

  it("does not change the list it was given", () => {
    const old = { invites: [row({ id: "b" })] };
    withSentInvite(old, row());
    expect(old.invites).toHaveLength(1);
  });
});

describe("the Team page", () => {
  const src = readFileSync(
    join(import.meta.dirname, "..", "src/routes/_authenticated/settings.users.tsx"),
    "utf8",
  );
  it("lists the invite it just sent, then still refetches", () => {
    const ok = src.slice(src.indexOf("const createMut"), src.indexOf("const revokeMut"));
    expect(ok).toContain("withSentInvite(");
    expect(ok).toContain('qc.invalidateQueries({ queryKey: ["org-invites"] })');
    expect(ok.indexOf("withSentInvite(")).toBeLessThan(ok.indexOf("invalidateQueries"));
  });
});
