import { beforeEach, describe, expect, it, vi } from "vitest";

// storedGateCode (#1266 follow-up): a failed read must surface, not look like
// "no stored code" (which would skip the access alert and let a save overwrite).
const state: { result: { data: unknown; error: unknown }; rpc: { data: unknown; error: unknown } } = {
  result: { data: null, error: null },
  rpc: { data: null, error: null },
};

vi.mock("@/integrations/supabase/client.server", () => {
  const q: any = {
    select: () => q,
    eq: () => q,
    maybeSingle: async () => state.result,
  };
  return { supabaseAdmin: { from: () => q, rpc: async () => state.rpc } };
});

import { storedGateCode } from "@/lib/field-notify.server";

const MSG = "The entry details couldn't be loaded. Please try again.";

describe("storedGateCode", () => {
  beforeEach(() => {
    state.result = { data: null, error: null };
    state.rpc = { data: null, error: null };
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("throws when the row read fails", async () => {
    state.result = { data: null, error: { code: "XX000", message: "boom" } };
    await expect(storedGateCode("p1", "o1")).rejects.toThrow(MSG);
  });

  it("throws when the code cannot be opened", async () => {
    state.result = { data: { id: "p1", gate_code: "cipher" }, error: null };
    state.rpc = { data: null, error: { code: "XX000", message: "boom" } };
    await expect(storedGateCode("p1", "o1")).rejects.toThrow(MSG);
  });

  it("is null only when there is no such property", async () => {
    await expect(storedGateCode("p1", "o1")).resolves.toBeNull();
  });

  it("returns the opened code", async () => {
    state.result = { data: { id: "p1", gate_code: "cipher" }, error: null };
    state.rpc = { data: [{ property_id: "p1", gate_code: "1234" }], error: null };
    await expect(storedGateCode("p1", "o1")).resolves.toBe("1234");
  });
});
