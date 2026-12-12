// @vitest-environment happy-dom
// #1286: a failed unsubscribe showed the server's own words ("Failed to process
// unsubscribe") and took the button away, and a 500 on the lookup read
// "invalid or has expired" about a good link.

import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opts: unknown) => ({ options: opts }),
  useSearch: () => ({ token: "abcdefghijklmnop" }),
}));

const json = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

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

const button = (host: HTMLElement) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === "Unsubscribe");

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("/unsubscribe when the server fails", () => {
  it("keeps the Unsubscribe button and plain words after a failed press, then works on retry", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(200, { valid: true }))
      .mockResolvedValueOnce(json(500, { error: "Failed to process unsubscribe" }))
      .mockResolvedValueOnce(json(200, { success: true }));
    vi.stubGlobal("fetch", fetchMock);
    const host = await renderPage();

    await act(async () => button(host)!.click());
    await act(async () => {});
    expect(host.textContent).not.toContain("Failed to process unsubscribe");
    expect(host.textContent).not.toMatch(/\bFailed\b/);
    expect(host.textContent).toContain("That didn't save. Try again in a minute.");
    expect(button(host)).toBeTruthy();

    await act(async () => button(host)!.click());
    await act(async () => {});
    expect(host.textContent).toContain("You've been unsubscribed");
  });

  it("does not call a good link invalid when the lookup answers 500", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(500, { error: "Server configuration error" })));
    const host = await renderPage();
    expect(host.textContent).not.toContain("invalid or has expired");
    expect(host.textContent).toContain(
      "This page didn't load. Check your connection and try again.",
    );
  });
});
