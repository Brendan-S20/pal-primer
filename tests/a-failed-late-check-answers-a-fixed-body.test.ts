// late-check's 500 body used to be the error's own text. The response is
// stored in net._http_response, and a database or provider message can quote
// a tech's name or an address. It is now a fixed body plus the error's code.
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/cron-auth.server", () => ({
  authorizeCronRequest: () => ({ ok: true }),
  cronUnauthorized: () => new Response("no", { status: 401 }),
}));
vi.mock("@/lib/field-notify.server", () => ({
  checkStuckTrucks: async () => {
    throw Object.assign(new Error('insert failed for "pat@example.test" at 12 Elm St'), {
      code: "23505",
    });
  },
}));

type Handler = (ctx: { request: Request }) => Promise<Response>;

describe("a failed late-check", () => {
  it("answers 500 with a fixed body and the error's code, never its text", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const mod = await import("@/routes/api/public/hooks/late-check");
    const POST = (mod.Route as unknown as { options: { server: { handlers: { POST: Handler } } } })
      .options.server.handlers.POST;
    const res = await POST({
      request: new Request("https://app.houndstack.com/api/public/hooks/late-check", {
        method: "POST",
      }),
    });
    const text = await res.text();
    expect(res.status).toBe(500);
    expect(JSON.parse(text)).toEqual({ ok: false, error: "late-check failed", code: "23505" });
    expect(text).not.toMatch(/pat|@|Elm/);
  });
});
