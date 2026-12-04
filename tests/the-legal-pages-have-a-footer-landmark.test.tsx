// @vitest-environment happy-dom
//
// The /legal/* pages put the compliance footer inside <main>. A <footer> that
// is a descendant of main (or article, section, aside, nav, header) is not a
// contentinfo landmark, so a screen reader could not jump to it on the privacy
// policy, terms or SMS pages, though it can on /auth and /get-started.

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, ...rest }: { to: string; children?: ReactNode }) =>
    createElement("a", { href: to, ...rest }, children),
  useRouter: () => ({ history: { back: () => {} } }),
  useCanGoBack: () => false,
}));

import { LegalShell } from "@/components/LegalShell";

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

describe("LegalShell footer landmark", () => {
  it("renders the compliance footer outside main, as a contentinfo landmark", () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        createElement(LegalShell, { title: "Privacy Policy", updated: "Nov 9, 2026" }, "Body"),
      ),
    );
    const main = host.querySelector("main");
    expect(main?.querySelector("h1")?.textContent).toBe("Privacy Policy");
    const footers = host.querySelectorAll("footer");
    expect(footers).toHaveLength(1);
    const footer = footers[0];
    expect(footer.closest("main, article, aside, section, nav, header")).toBeNull();
    expect(main?.contains(footer)).toBe(false);
    expect(footer.textContent).toContain("Opt out of texts");
  });
});
