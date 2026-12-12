// #1304: when bootstrapOrganization failed on the server, the signup showed the
// database's own text. It now shows the save sentence.
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start", async () => ({
  createServerOnlyFn: (f: unknown) => f,
  createServerFn: (await import("./helpers/plain-server-fn")).plainServerFn,
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));

import { bootstrapOrganization } from "@/lib/org.functions";
import { signupFailureText } from "@/lib/finish-signup";
import { COULDNT_REACH } from "@/lib/readable-error";

const setup = async (error: { message: string; code: string }) => {
  const supabase = { rpc: async () => ({ data: null, error }) };
  const call = bootstrapOrganization as unknown as (o: unknown) => Promise<unknown>;
  const thrown = await call({
    data: { orgName: "Happy Paws", displayName: "Sam" },
    context: { supabase, userId: "u1" },
  }).catch((e: unknown) => e);
  return signupFailureText(thrown);
};

describe("a failed setup on the server", () => {
  it("shows the save sentence, never the database's text", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const said = await setup({
      code: "23505",
      message: 'duplicate key value violates unique constraint "organizations_slug_key"',
    });
    expect(said).toBe("That didn't save. Try again in a minute.");
    expect(JSON.stringify(log.mock.calls)).not.toContain("organizations_slug_key");
    log.mockRestore();
  });

  it("keeps our own refusal and the no-answer sentence", async () => {
    const own = 'Enter your real business name (not blank or a placeholder like "Test").';
    expect(await setup({ code: "23514", message: own })).toBe(own);
    expect(await setup({ code: "", message: "TypeError: fetch failed" })).toBe(COULDNT_REACH);
  });
});
