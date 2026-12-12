// The shared phone helpers on signed-out pages: another country's number read
// as a US one, an extension's digit was dialled as part of the number, and the
// portal footer linked numbers that cannot be dialled.
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { formatPhone } from "@/lib/format";
import { telHref } from "@/lib/booking-page";

const state = vi.hoisted(() => ({ ctx: {} as Record<string, unknown> }));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({
    options,
    useParams: () => ({ slug: "s", token: "t" }),
  }),
  Link: ({ children }: { children?: unknown }) => createElement("a", null, children as never),
  Outlet: () => null,
  useRouterState: () => "/portal/s/t",
}));
vi.mock("@/components/PushToggle", () => ({ PushToggle: () => null }));
vi.mock("@/lib/portal-ui", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/portal-ui")>()),
  PortalProvider: ({ children }: { children?: unknown }) => children,
  usePortalCtx: () => state.ctx,
}));

import { Route } from "@/routes/portal.$slug.$token";

function footer(contact_phone: string) {
  state.ctx = {
    token: "t",
    slug: "s",
    verified: true,
    contextQ: { data: { valid: true, textsLive: true } },
    clientQ: { data: { contact_phone } },
  };
  const Layout = (Route as unknown as { options: { component: () => null } }).options.component;
  const html = renderToStaticMarkup(createElement(Layout));
  return html.slice(html.indexOf("<footer"), html.indexOf("</footer>"));
}

describe("formatPhone", () => {
  it.each(["+45 12 34 56 78", "(+45) 12 34 56 78", "555-0142 ext 123", "734-555-0142 x5"])(
    "shows %s as typed",
    (typed) => expect(formatPhone(typed)).toBe(typed),
  );

  it.each(["7345550142", "17345550142", "+17345550142", "+1 (734) 555-0142"])(
    "still formats %s",
    (typed) => expect(formatPhone(typed)).toBe("(734) 555-0142"),
  );

  it("is empty for only spaces", () => expect(formatPhone("   ")).toBe(""));
});

describe("telHref leaves the extension out of the number", () => {
  it.each([
    "734-555-0142 ext 5",
    "734-555-0142 ext. 5",
    "(734) 555-0142, extension 12",
    "7345550142x5",
    "734-555-0142 #5",
  ])("%s", (typed) => expect(telHref(typed)).toBe("tel:7345550142"));
});

describe("the portal footer", () => {
  it("dials and texts the number without its extension, and shows it as typed", () => {
    const html = footer("734-555-0142 ext 5");
    expect(html).toContain('href="tel:7345550142"');
    expect(html).toContain('href="sms:7345550142"');
    expect(html).toContain("734-555-0142 ext 5");
  });

  it.each(["12", "   "])("draws no call or text link for %j", (typed) => {
    const html = footer(typed);
    expect(html).not.toContain("tel:");
    expect(html).not.toContain("sms:");
    expect(html).not.toContain("<a");
  });
});
