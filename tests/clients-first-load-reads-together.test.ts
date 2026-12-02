import { describe, expect, it, vi } from "vitest";
import { readTogether } from "@/lib/clients-first-load";

const tick = () => new Promise((r) => setTimeout(r, 5));

describe("/clients first load reads together", () => {
  it("sends parts that start in the same tick in one request and hands each its own part", async () => {
    const send = vi.fn(async () => ({
      page: { ok: true, data: "P" },
      summary: { ok: true, data: "S" },
      coverage: undefined,
    }));
    const direct = vi.fn(async () => "direct");
    const [p, s] = await Promise.all([
      readTogether("page", { q: "a" }, send as never, direct as never),
      readTogether("summary", undefined, send as never, direct as never),
    ]);
    expect([p, s]).toEqual(["P", "S"]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ data: { page: { q: "a" }, summary: true } });
    expect(direct).not.toHaveBeenCalled();
  });

  it("a part that failed rejects only its own read, with its message", async () => {
    const send = vi.fn(async () => ({
      page: { ok: false, error: "boom" },
      summary: { ok: true, data: "S" },
    }));
    const a = readTogether("page", {}, send as never, (async () => "x") as never);
    const b = readTogether("summary", undefined, send as never, (async () => "x") as never);
    await expect(a).rejects.toThrow("boom");
    await expect(b).resolves.toBe("S");
  });

  it("a read made alone goes through the function it always used", async () => {
    const send = vi.fn();
    const direct = vi.fn(async () => "alone");
    await expect(readTogether("page", {}, send as never, direct)).resolves.toBe("alone");
    await tick();
    expect(send).not.toHaveBeenCalled();
    expect(direct).toHaveBeenCalledTimes(1);
  });

  it("a part the answer lacks falls back to its own function", async () => {
    const send = vi.fn(async () => ({ page: { ok: true, data: "P" } }));
    const direct = vi.fn(async () => "fallback");
    const [p, c] = await Promise.all([
      readTogether("page", {}, send as never, (async () => "x") as never),
      readTogether("coverage", undefined, send as never, direct),
    ]);
    expect([p, c]).toEqual(["P", "fallback"]);
  });

  it("a failed bundled request rejects every read in it", async () => {
    const send = vi.fn(async () => {
      throw new Error("down");
    });
    const a = readTogether("page", {}, send as never, (async () => "x") as never);
    const b = readTogether("coverage", undefined, send as never, (async () => "x") as never);
    await expect(a).rejects.toThrow("down");
    await expect(b).rejects.toThrow("down");
  });
});
