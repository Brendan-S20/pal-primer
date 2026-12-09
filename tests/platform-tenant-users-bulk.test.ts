// The tenant Users tab asked for one account per member and never said when
// anybody last signed in (#1129 item 9).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { tenantUserRows } from "@/lib/platform-tenant-users";

const read = (p: string) => readFileSync(fileURLToPath(new URL(`../${p}`, import.meta.url)), "utf8");

const member = (n: number) => ({ user_id: `u${n}`, role: "tech", created_at: "2026-01-01T00:00:00Z" });
const account = (n: number, last: string | null = null) => ({
  id: `u${n}`,
  email: `u${n}@example.test`,
  last_sign_in_at: last,
});

function admin(users: ReturnType<typeof account>[], listError: string | null = null) {
  const listUsers = vi.fn(async ({ page, perPage }: { page: number; perPage: number }) =>
    listError
      ? { data: null, error: { message: listError } }
      : { data: { users: users.slice((page - 1) * perPage, page * perPage) }, error: null },
  );
  const getUserById = vi.fn(async (_id: string) => ({ data: { user: null as any } }));
  return { client: { auth: { admin: { listUsers, getUserById } } }, listUsers, getUserById };
}

describe("tenant users", () => {
  it("reads accounts a page at a time, never one per member", async () => {
    const accounts = Array.from({ length: 1500 }, (_, i) => account(i, "2026-12-01T10:00:00Z"));
    const a = admin(accounts);
    const rows = await tenantUserRows(a.client, [member(3), member(1200), member(1499)]);
    expect(a.listUsers).toHaveBeenCalledTimes(2);
    expect(a.getUserById).not.toHaveBeenCalled();
    expect(rows.map((r) => r.email)).toEqual(["u3@example.test", "u1200@example.test", "u1499@example.test"]);
    expect(rows[1].last_sign_in_at).toBe("2026-12-01T10:00:00Z");
  });

  it("tells never signed in apart from an account it could not read", async () => {
    const a = admin([account(1)]);
    const [never, unknown] = await tenantUserRows(a.client, [member(1), member(2)]);
    expect(never).toMatchObject({ last_sign_in_at: null, account_read: true });
    expect(unknown).toMatchObject({ email: null, account_read: false });
  });

  it("still shows members when the list call fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const a = admin([], "boom");
    a.getUserById.mockResolvedValue({ data: { user: account(1, "2026-12-02T00:00:00Z") } });
    const [row] = await tenantUserRows(a.client, [member(1)]);
    expect(row).toMatchObject({ email: "u1@example.test", account_read: true });
    warn.mockRestore();
  });

  it("reads nothing for a business with no members", async () => {
    const a = admin([account(1)]);
    expect(await tenantUserRows(a.client, [])).toEqual([]);
    expect(a.listUsers).not.toHaveBeenCalled();
  });

  it("checks platform admin before any read, and shows Never", () => {
    const src = read("src/lib/platform-tenant.functions.ts");
    const fn = src.slice(src.indexOf("export const getTenantDetail"), src.indexOf("// ── Notes"));
    expect(fn.indexOf("assertPlatformAdmin(")).toBeGreaterThan(-1);
    expect(fn.indexOf("assertPlatformAdmin(")).toBeLessThan(fn.indexOf("client.server"));
    expect(fn).toMatch(/tenantUserRows\(/);
    expect(read("src/routes/platform.tenants.$id.tsx")).toMatch(/u\.account_read \? "Never" : "-"/);
  });
});
