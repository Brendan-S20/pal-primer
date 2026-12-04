// @vitest-environment happy-dom
//
// #1161. The entry pages (/auth, /get-started, /reset-password, /sign-up,
// /two-step, /access-off, /legal/sms-opt-in) share PublicShell, which had no
// <main>, so a screen reader had no landmark to jump to the form. The footer
// must stay outside it so it remains the page's contentinfo landmark.

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: unknown; to: string }) =>
    createElement("a", { href: to }, children as never),
}));

import { PublicShell } from "@/components/PublicShell";

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

function render() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      createElement(
        PublicShell,
        null,
        createElement("form", { "data-testid": "form" }, "Create your account"),
        createElement("p", { "data-testid": "below" }, "Below the form"),
      ),
    );
  });
  return host;
}

describe("PublicShell landmarks (#1161)", () => {
  it("wraps the page content in exactly one main landmark", () => {
    const el = render();
    const mains = el.querySelectorAll("main, [role=main]");
    expect(mains).toHaveLength(1);
    expect(mains[0].querySelector("[data-testid=form]")).not.toBeNull();
  });

  it("keeps the footer outside main so it stays the contentinfo landmark", () => {
    const el = render();
    const footer = el.querySelector("footer");
    expect(footer).not.toBeNull();
    expect(el.querySelector("main")!.contains(footer)).toBe(false);
  });

  it("keeps the 24px gap between the children that the page had before main", () => {
    const el = render();
    const main = el.querySelector("main")!;
    // The container's space-y-6 no longer reaches the children, so main repeats it.
    expect(main.className).toContain("space-y-6");
    expect([...main.children].map((c) => c.getAttribute("data-testid"))).toEqual(["form", "below"]);
    // main and the footer are still siblings under the container's own space-y-6,
    // so the gap above the footer is unchanged.
    const container = main.parentElement!;
    expect(container.className).toContain("space-y-6");
    expect(container.contains(el.querySelector("footer"))).toBe(true);
    expect(el.querySelector("footer")!.parentElement).toBe(container);
  });
});
