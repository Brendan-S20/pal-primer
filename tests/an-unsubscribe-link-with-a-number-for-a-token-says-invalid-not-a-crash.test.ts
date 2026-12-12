// The router reads ?token=123 as the NUMBER 123, and ?token=a&token=b as a
// list. validateSearch used to throw on both, so the person landed on the
// app's generic route-error page instead of "This unsubscribe link is invalid
// or has expired." Now a token that is not a string is the same as no token.
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opts: unknown) => ({ options: opts }),
  useSearch: () => ({}),
}));

async function validate(input: Record<string, unknown>) {
  const { Route } = await import("@/routes/unsubscribe");
  return (
    Route as unknown as {
      options: { validateSearch: (s: Record<string, unknown>) => { token?: string } };
    }
  ).options.validateSearch(input);
}

describe("unsubscribe ?token that is not a string", () => {
  it.each([[123], [["a", "b"]], [{ x: 1 }], [true]])("does not throw for %j", async (t) => {
    expect(await validate({ token: t })).toEqual({ token: undefined });
  });
  it("keeps a real token", async () => {
    expect(await validate({ token: "abcdefghijklmnop" })).toEqual({ token: "abcdefghijklmnop" });
  });
});
