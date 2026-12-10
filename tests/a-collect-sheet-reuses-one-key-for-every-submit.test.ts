import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(p, "utf8");
const myDay = read("src/routes/_authenticated/my-day.tsx");
const sql = read("supabase/migrations/20261015120000_a-check-for-less-than-the-bill.sql");
const idx = read("supabase/migrations/20261002150000_the-cash-a-tech-took-had-nowhere-to-go.sql");

describe("collecting a payment: one key per open sheet", () => {
  it("does not mint a new key on every call", () => {
    expect(myDay).not.toMatch(/const clientKey = newClientKey\(\);/);
    expect(myDay).toMatch(/collectKey\.current \?\?= newClientKey\(\)/);
  });

  it("forgets the key on success, on opening and on closing the sheet", () => {
    const resets = myDay.match(/collectKey\.current = null;/g) ?? [];
    expect(resets.length).toBe(4);
  });

  it("the server finds the first row by that key (unique index + lookup)", () => {
    expect(idx).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS field_collections_client_key/);
    expect(sql).toMatch(/WHERE fc\.client_key = _client_key/);
  });
});
