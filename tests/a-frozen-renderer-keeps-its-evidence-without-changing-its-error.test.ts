import { describe, expect, it } from "vitest";
import { captureFreezeEvidence } from "./viewports/fixtures/freeze-evidence";
import { watchForFreeze } from "./viewports/fixtures/frozen-renderer";

/** #813: evidence for a frozen renderer is diagnostics only. The gate's error
 *  is the same, first, whatever the capture does. */

const never = () => new Promise<unknown>(() => {});

function frozenPage() {
  const handlers: Record<string, (e: unknown) => void> = {};
  const cdp = {
    send: (m: string) => {
      if (m === "Debugger.pause")
        queueMicrotask(() =>
          handlers["Debugger.paused"]?.({
            callFrames: [
              { functionName: "spin", url: "http://x/src/a.tsx", location: { lineNumber: 1 } },
            ],
          }),
        );
      return Promise.resolve({});
    },
    once: (ev: string, fn: (e: unknown) => void) => void (handlers[ev] = fn),
    detach: () => Promise.resolve(),
  };
  return {
    evaluate: never, // the page never answers
    context: () => ({ newCDPSession: async () => cdp, browser: () => null }),
  } as never;
}

describe("captureFreezeEvidence", () => {
  it("returns what answered and names what did not, within its cap", async () => {
    const t = Date.now();
    const out = await captureFreezeEvidence(
      {
        ok: async () => 1,
        boom: async () => {
          throw new Error("nope");
        },
        hung: never,
        sync: () => {
          throw new Error("sync");
        },
      },
      50,
    );
    expect(out.ok).toBe(1);
    expect(out.boom).toEqual({ unavailable: "nope" });
    expect(out.hung).toEqual({ unavailable: "no answer within 50ms" });
    expect(out.sync).toEqual({ unavailable: "sync" });
    expect(Date.now() - t).toBeLessThan(1000);
  });
});

describe("a frozen page still fails with the same error", () => {
  const MSG =
    /^x at 360: the page stopped answering after opening it\. Its main thread did not respond for 0\.02s/;

  for (const [name, evidence] of [
    [
      "the capture throws",
      {
        a: async () => {
          throw new Error("capture broke");
        },
      },
    ],
    ["the capture hangs", { a: never }],
    ["the capture is empty", {}],
  ] as const) {
    it(`when ${name}`, async () => {
      const freeze = await watchForFreeze(frozenPage());
      await expect(
        freeze.expectAnswers("x at 360", "after opening it", 20, evidence),
      ).rejects.toThrow(MSG);
    });
  }
});
