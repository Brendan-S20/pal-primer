import { describe, expect, it } from "vitest";
import { pauseAllFailedMessage } from "@/lib/pause-all-message";

describe("Pause all services: the partial-failure toast", () => {
  it("a server sentence that ends in a period does not double it", () => {
    expect(pauseAllFailedMessage(new Error("That plan is already paused."))).toBe(
      "Some services may not have paused: That plan is already paused. Check the Services tab.",
    );
  });
  it("a server sentence without a period is kept as it is", () => {
    expect(pauseAllFailedMessage(new Error("That plan is already paused"))).toBe(
      "Some services may not have paused: That plan is already paused. Check the Services tab.",
    );
  });
  it("no sentence of its own: no colon and no generic fallback text", () => {
    for (const e of [new Error(""), "", null, new Error('[{"code":"invalid_type","path":["subscriptionId"],"message":"Required"}]')]) {
      const m = pauseAllFailedMessage(e);
      expect(m).toBe("Some services may not have paused. Check the Services tab.");
      expect(m).not.toContain("did not save");
      expect(m).not.toContain("..");
    }
  });
});
