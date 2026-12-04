// @vitest-environment happy-dom
//
// #1165. /unsubscribe has its own layout (not PublicShell) and was a bare
// <div>, so a screen reader had no main landmark to jump to.

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opts: { component: ComponentType }) => ({ options: opts }),
  useSearch: () => ({ token: undefined }),
}));

import { Route } from "@/routes/unsubscribe";

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

describe("/unsubscribe landmarks (#1165)", () => {
  it("wraps the card in one main landmark that holds the h1", () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const Page = (Route as unknown as { options: { component: ComponentType } }).options.component;
    act(() => root!.render(createElement(Page)));
    const mains = host.querySelectorAll("main");
    expect(mains).toHaveLength(1);
    expect(mains[0].querySelector("h1")?.textContent).toBe("Email preferences");
  });
});
