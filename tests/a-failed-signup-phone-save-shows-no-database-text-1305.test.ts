// #1305: a rejected phone save at setup showed the database's own text (which
// can quote the number), and the retry must still work after it.
import { describe, expect, it, vi } from "vitest";
import { applySignupPhone, type AdminClient } from "@/lib/signup-contact.server";

type Call = { table: string; patch: Record<string, unknown> };

function admin(failFirst: boolean) {
  const calls: Call[] = [];
  let failed = !failFirst;
  const client: AdminClient = {
    from: (table: string) => ({
      update: (patch: Record<string, unknown>) => {
        calls.push({ table, patch });
        const b: {
          eq: () => unknown;
          is: () => unknown;
          then: (r: (v: unknown) => unknown) => unknown;
        } = {
          eq: () => b,
          is: () => b,
          then: (res: (v: unknown) => unknown) => {
            if (!failed) {
              failed = true;
              return res({
                error: { code: "23505", message: 'duplicate key value: "313-555-0100"' },
              });
            }
            return res({ error: null });
          },
        };
        return b;
      },
    }),
  };
  return { client, calls };
}

const args = { orgId: "org1", userId: "u1", phone: "313-555-0100" };

describe("a failed phone save at setup (#1305)", () => {
  it("throws without the database text, logs only the code, and a retry saves", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const a = admin(true);
    const err = await applySignupPhone(a.client, args).then(
      () => null,
      (e: Error) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).toBe("Your phone number was not saved.");
    expect(err!.message).not.toContain("313");
    expect(JSON.stringify(spy.mock.calls)).not.toContain("313-555");
    expect(JSON.stringify(spy.mock.calls)).toContain("23505");

    // The retry (same call, as the second sign-in does) writes both rows.
    await expect(applySignupPhone(a.client, args)).resolves.toBeUndefined();
    const tables = a.calls.map((c) => c.table);
    expect(tables).toContain("organizations");
    expect(tables).toContain("staff");
    spy.mockRestore();
  });
});
