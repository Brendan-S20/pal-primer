import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { orgsWithoutActiveOwner } from "@/lib/platform-owners";

const org = (id: string, created_at = "2026-01-01T00:00:00Z") => ({
  id,
  name: `Org ${id}`,
  created_at,
});

describe("orgsWithoutActiveOwner", () => {
  it("lists an org with no owner role", () => {
    const r = orgsWithoutActiveOwner([org("a")], [], [{ organization_id: "a", user_id: "u" }]);
    expect(r.count).toBe(1);
  });
  it("lists an org whose owner is deactivated", () => {
    const r = orgsWithoutActiveOwner([org("a")], [{ organization_id: "a", user_id: "u" }], []);
    expect(r.count).toBe(1);
  });
  it("does not list an org with an active owner", () => {
    const r = orgsWithoutActiveOwner(
      [org("a")],
      [{ organization_id: "a", user_id: "u" }],
      [{ organization_id: "a", user_id: "u" }],
    );
    expect(r).toEqual({ count: 0, orgs: [] });
  });
  it("does not count an active staff row from another org", () => {
    const r = orgsWithoutActiveOwner(
      [org("a")],
      [{ organization_id: "a", user_id: "u" }],
      [{ organization_id: "b", user_id: "u" }],
    );
    expect(r.count).toBe(1);
  });
  it("one active owner among several is enough; newest first", () => {
    const r = orgsWithoutActiveOwner(
      [org("a", "2026-01-01T00:00:00Z"), org("b", "2026-02-01T00:00:00Z"), org("c")],
      [
        { organization_id: "c", user_id: "x" },
        { organization_id: "c", user_id: "y" },
      ],
      [{ organization_id: "c", user_id: "y" }],
    );
    expect(r.orgs.map((o) => o.id)).toEqual(["b", "a"]);
  });
});

describe("the server function", () => {
  const src = readFileSync("src/lib/platform-owners.functions.ts", "utf8");
  it("checks platform admin before touching the admin client", () => {
    expect(src.indexOf("is_platform_admin")).toBeGreaterThan(-1);
    expect(src.indexOf("Forbidden")).toBeLessThan(src.indexOf("client.server"));
  });
  it("reads only; the reader never writes", () => {
    const rd = readFileSync("src/lib/platform-owners-read.server.ts", "utf8");
    expect(rd).not.toMatch(/\.(insert|update|delete|upsert|rpc)\(/);
    expect(rd.match(/\.select\("[^"]*"/g)?.join(" ")).not.toMatch(/email|phone|name_/);
  });
});
