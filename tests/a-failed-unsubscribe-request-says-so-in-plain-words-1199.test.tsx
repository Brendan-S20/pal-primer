// @vitest-environment happy-dom
// #1199: a failed request on /unsubscribe showed the browser's raw error text.

import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opts: unknown) => ({ options: opts }),
  useSearch: () => ({ token: "abcdefghijklmnop" }),
}));

async function renderPage() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const { Route } = await import("@/routes/unsubscribe");
  const Page = (Route as unknown as { options: { component: () => JSX.Element } }).options
    .component;
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<Page />);
  });
  await act(async () => {});
  return host;
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("/unsubscribe when the request itself fails", () => {
  it("says the page did not load, not 'Failed to fetch'", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    const host = await renderPage();
    expect(host.textContent).toContain(
      "This page didn't load. Check your connection and try again.",
    );
    expect(host.textContent).not.toContain("Failed to fetch");
  });

  it("does not show a JSON parse error when the answer is not JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.reject(new SyntaxError("Unexpected token '<', \"<!doctype\"...")),
      }),
    );
    const host = await renderPage();
    expect(host.textContent).toContain(
      "This page didn't load. Check your connection and try again.",
    );
    expect(host.textContent).not.toContain("Unexpected token");
  });

  it("still shows the invalid-link text for a 404 answer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
        json: async () => ({ error: "Invalid or expired token" }),
      }),
    );
    const host = await renderPage();
    expect(host.textContent).toContain("invalid or has expired");
  });
});
