// #1219: sendPushToUser asked only for the person's devices, never whether
// they were still on, so somebody turned off went on getting notifications.
import { beforeEach, describe, expect, it, vi } from "vitest";

let staff: { data: { active: boolean }[] | null; error: { message: string } | null };
const read: string[] = [];

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from(table: string) {
      read.push(table);
      const result = table === "staff" ? staff : { data: [], error: null };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        then: (ok: (v: unknown) => unknown) => Promise.resolve(result).then(ok),
      };
      return chain;
    },
  },
}));

const send = async () => {
  const { sendPushToUser } = await import("@/lib/push.server");
  return sendPushToUser("user-1", { title: "t", body: "b" });
};

describe("a push to a person", () => {
  beforeEach(() => {
    read.length = 0;
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("never looks for a turned-off person's devices", async () => {
    staff = { data: [{ active: false }], error: null };
    expect(await send()).toEqual({ sent: 0, failed: 0 });
    expect(read).toEqual(["staff"]);
  });

  it("still reaches somebody who is on", async () => {
    staff = { data: [{ active: false }, { active: true }], error: null };
    await send();
    expect(read).toContain("push_subscriptions");
  });

  it("still reaches somebody with no staff row", async () => {
    staff = { data: [], error: null };
    await send();
    expect(read).toContain("push_subscriptions");
  });

  it("sends nothing when it cannot tell", async () => {
    staff = { data: null, error: { message: "down" } };
    expect(await send()).toEqual({ sent: 0, failed: 0 });
    expect(read).toEqual(["staff"]);
  });
});
