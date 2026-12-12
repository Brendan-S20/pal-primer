// @vitest-environment happy-dom
// #1300: "What carriers will read" vanished when its load failed, and the owner
// could still submit without having seen it. A failed load now says so with a
// Retry (never the server's text); still loading shows nothing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";

const RAW = 'relation "texting_lines" does not exist (SECRET-RAW-TEXT)';
const ctx = vi.hoisted(() => ({ fail: true, calls: 0 }));

vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: (f: unknown) => f,
}));
vi.mock("@/lib/texting-filing.functions", () => ({
  getTextingFilingContext: async () => {
    ctx.calls++;
    if (ctx.fail) throw new Error(RAW);
    return {
      businessName: "Happy Paws",
      lines: [],
      portalUrl: "https://example.test/portal",
      bookingUrl: null,
      googleReviewUrl: null,
    };
  },
}));

import { TextingFilingReview } from "@/components/settings/TextingFilingReview";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: { root: Root; el: HTMLElement } | null = null;
afterEach(async () => {
  if (mounted) await act(async () => mounted!.root.unmount());
  mounted?.el.remove();
  mounted = null;
  ctx.fail = true;
  ctx.calls = 0;
});
const tick = () => act(() => new Promise<void>((r) => setTimeout(r, 10)));
const text = () => document.body.textContent ?? "";
async function until(check: () => unknown) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await tick();
  }
  throw new Error(`timed out; the page reads: ${text()}`);
}

async function mount() {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={qc}>
        <TextingFilingReview
          dba="Happy Paws"
          legalName="Happy Paws LLC"
          businessEmail="a@example.test"
          websiteUrl="https://example.test"
        />
      </QueryClientProvider>,
    ),
  );
  mounted = { root, el };
}

describe("What carriers will read, when its load fails (#1300)", () => {
  it("says it could not load, without the server's text, and Retry loads it", async () => {
    await mount();
    await until(() => text().includes("Couldn't load what carriers will read."));
    expect(text()).not.toMatch(/SECRET-RAW-TEXT|texting_lines/);
    expect(document.querySelector('[data-testid="texting-filing-review"]')).toBeNull();

    ctx.fail = false;
    const retry = [...document.querySelectorAll("button")].find((b) => b.textContent === "Retry")!;
    expect(retry).toBeTruthy();
    await act(async () => retry.click());
    await until(() => document.querySelector('[data-testid="texting-filing-review"]'));
    expect(text()).toContain("What carriers will read");
    expect(text()).not.toContain("Couldn't load");
    expect(ctx.calls).toBe(2);
  });

  it("shows nothing at all while it is still loading", async () => {
    ctx.fail = false;
    await mount();
    expect(text()).not.toContain("Couldn't load");
  });
});
