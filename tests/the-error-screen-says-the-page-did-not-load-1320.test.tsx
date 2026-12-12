// @vitest-environment happy-dom
// #1320: a workspace read that failed put its raw text on the error screen.
import { describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: vi.fn() }) }));
vi.mock("@/lib/lovable-error-reporting", () => ({ reportLovableError: vi.fn() }));
vi.mock("@/lib/monitoring/client", () => ({ reportBoundaryError: vi.fn() }));

import { RouteError } from "@/components/RouteError";
import { ScreenError } from "@/lib/screen-error";
import { ACCESS_TURNED_OFF } from "@/lib/authz.server";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function shown(error: unknown): string {
  const host = document.createElement("div");
  const root = createRoot(host);
  act(() => root.render(createElement(RouteError, { error, reset: () => {} })));
  const text = host.textContent ?? "";
  act(() => root.unmount());
  return text;
}

describe("the default error screen", () => {
  it("says the page did not load, and logs the raw text", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const raw = new Error('permission denied for table "organizations"');
    const text = shown(raw);
    expect(text).toContain("This page didn't load. Check your connection and try again.");
    expect(text).not.toContain("permission denied");
    expect(log).toHaveBeenCalledWith(raw);
    log.mockRestore();
  });

  it("keeps our own sentences", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const own = "HoundStack is not answering right now. Try again in a minute.";
    expect(shown(new ScreenError(own))).toContain(own);
    expect(shown(new Error(ACCESS_TURNED_OFF))).toContain(ACCESS_TURNED_OFF);
    vi.restoreAllMocks();
  });
});
