// #1291: a dropped connection while accepting an invite used to be read as a
// refusal. The token was forgotten and the raw library text reached /auth.
// Now no answer keeps the token and says the app's own "couldn't reach" line;
// a real refusal still drops the token.
// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ error: null as any }));
vi.mock("@/lib/org.functions", () => ({ bootstrapOrganization: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: async () => ({ data: null, error: state.error }) },
}));

const {
  acceptPendingInvite,
  InviteUnreachableError,
  InviteRefusedError,
  rememberInviteToken,
  pendingInviteToken,
} = await import("@/lib/ensure-workspace");
const { COULDNT_REACH } = await import("@/lib/readable-error");

beforeEach(() => {
  localStorage.clear();
  rememberInviteToken("tok-1291");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("accepting an invite when no answer comes back", () => {
  it.each([
    ["a browser fetch failure", { message: "TypeError: Failed to fetch" }],
    ["a gateway error", { message: "bad gateway", status: 502 }],
    ["a dropped request", { message: "x", status: 0 }],
    ["a retryable auth fetch", { message: "x", name: "AuthRetryableFetchError" }],
  ])("%s keeps the token and says the existing sentence", async (_n, error) => {
    state.error = error;
    const err = await acceptPendingInvite("tok-1291").catch((e) => e);
    expect(err).toBeInstanceOf(InviteUnreachableError);
    expect(err).not.toBeInstanceOf(InviteRefusedError);
    expect(err.message).toBe(COULDNT_REACH);
    expect(pendingInviteToken()).toBe("tok-1291");
  });

  it("never logs the raw text, only a tag", async () => {
    state.error = { message: "secret@example.com failed", status: 503 };
    await acceptPendingInvite("tok-1291").catch(() => {});
    const logged = JSON.stringify((console.error as any).mock.calls);
    expect(logged).not.toContain("secret@example.com");
  });

  it("a real refusal still forgets the token and keeps its own words", async () => {
    state.error = { message: "This invitation was sent to someone else.", code: "P0001" };
    const err = await acceptPendingInvite("tok-1291").catch((e) => e);
    expect(err).toBeInstanceOf(InviteRefusedError);
    expect(err.message).toBe("This invitation was sent to someone else.");
    expect(pendingInviteToken()).toBeNull();
  });
});
