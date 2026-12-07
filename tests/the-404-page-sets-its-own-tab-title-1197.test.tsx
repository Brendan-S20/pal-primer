// @vitest-environment happy-dom
// #1197: the 404 page left the tab titled just "HoundStack".

import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));

describe("the root 404 page", () => {
  it("titles the tab 'Page not found · HoundStack'", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    document.title = "HoundStack";
    const { PageNotFound } = await import("@/components/PageNotFound");
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(<PageNotFound />);
    });
    expect(document.title).toBe("Page not found · HoundStack");
    await act(async () => root.unmount());
  });
});
