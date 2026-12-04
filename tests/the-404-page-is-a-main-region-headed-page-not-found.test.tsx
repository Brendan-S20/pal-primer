// @vitest-environment happy-dom
// The signed-out 404 (e.g. app.houndstack.com/legal, found at 360/390/1280).
//
// It had no <main> landmark, and its only h1 was the number "404" with the
// words "Page not found" in an h2 below. A screen reader jumping to the main
// region found nothing, and the heading list said "404".

import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));

describe("the root 404 page", () => {
  it("is one main region whose only h1 reads 'Page not found'", async () => {
    const { PageNotFound } = await import("@/components/PageNotFound");
    const html = renderToStaticMarkup(<PageNotFound />);
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.querySelectorAll("main")).toHaveLength(1);
    const h1s = doc.querySelectorAll("main h1");
    expect(h1s).toHaveLength(1);
    expect(h1s[0].textContent).toBe("Page not found");
    expect(doc.querySelector("h2")).toBeNull();
    expect(doc.querySelector('main a[href="/"]')?.textContent).toBe("Go home");
  });
});
