// @vitest-environment happy-dom
//
// /q/{token} printed the business's phone as stored ("17345550142") on its
// contact button, while the booking page, the thank-you page and the client
// portal all show "(734) 555-0142" (#1070 formatted those and missed this one).

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ phone: null as string | null }));
const TOKEN = "3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opts: Record<string, unknown>) => ({
    options: opts,
    useParams: () => ({ token: TOKEN }),
  }),
}));
vi.mock("@tanstack/react-start", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-start")>()),
  useServerFn: (f: unknown) => f,
}));
vi.mock("@/lib/quotes.functions", () => ({
  getPublicQuote: async () => ({
    found: true,
    quote: {
      label: "Quote #1",
      status: "expired",
      title: "Weekly service",
      recipientName: "Sam Sample",
      validUntil: "2026-01-31",
      message: null,
      currency: "usd",
    },
    org: { name: "Acme Scoop Co.", phone: h.phone, email: null, timezone: "America/Detroit" },
    lines: [],
  }),
  respondToPublicQuote: async () => {
    throw new Error("not used");
  },
}));

const { Route } = await import("@/routes/q.$token");
const QuotePage = (Route as unknown as { options: { component: () => ReactNode } }).options
  .component;

let root: Root | undefined;
let container: HTMLDivElement | undefined;

async function open(phone: string | null) {
  h.phone = phone;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient();
  await act(async () =>
    root!.render(createElement(QueryClientProvider, { client }, createElement(QuotePage))),
  );
  const until = Date.now() + 3_000;
  while (Date.now() < until && container.textContent?.includes("Loading quote"))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
}

const callLink = () => container!.querySelector<HTMLAnchorElement>('a[href^="tel:"]');

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

describe("the public quote page's call button", () => {
  it("shows an unpunctuated US number formatted, and dials it as stored", async () => {
    await open("17345550142");
    expect(callLink()?.textContent?.trim()).toBe("(734) 555-0142");
    expect(callLink()?.getAttribute("href")).toBe("tel:17345550142");
  });

  it("dials a punctuated number as digits only", async () => {
    await open("(734) 555-0142");
    expect(callLink()?.getAttribute("href")).toBe("tel:7345550142");
  });

  it("leaves a number that is not a 10-digit US one as typed", async () => {
    await open("+44 20 7946 0958");
    expect(callLink()?.textContent?.trim()).toBe("+44 20 7946 0958");
  });

  it("shows no call button when the business has no number", async () => {
    await open(null);
    expect(callLink()).toBeNull();
  });
});
