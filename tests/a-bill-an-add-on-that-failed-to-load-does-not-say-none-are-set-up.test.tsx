// @vitest-environment happy-dom
//
// #1315. "Bill an add-on" on My Day said "No add-on services are set up yet"
// whenever the list was empty, including when the read had failed or was still
// loading, and sent the tech to the office about a setting that was correct.
// It now says the price list isn't available when the read failed (the
// existing addon.offlineNoList line), and nothing while it loads.
//
// The failed block drives a real query whose function rejects.

import { afterEach, describe, expect, it } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import i18n from "@/lib/i18n";
import { AddonEmptyNote } from "@/components/my-day/AddonEmptyNote";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NONE = i18n.getFixedT("en")("addon.noneSetUp");
const UNAVAILABLE = i18n.getFixedT("en")("addon.offlineNoList");

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function Harness({ fn, online }: { fn: () => Promise<{ services: unknown[] }>; online: boolean }) {
  const q = useQuery({ queryKey: ["addon-services"], queryFn: fn });
  return createElement(AddonEmptyNote, {
    pending: q.isPending,
    failed: q.isError,
    online,
  });
}

async function mount(fn: () => Promise<{ services: unknown[] }>, online = true) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(host);
  await act(async () => {
    root!.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(I18nextProvider, { i18n }, createElement(Harness, { fn, online })),
      ),
    );
  });
  return host;
}

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

describe("Bill an add-on with no price list to show", () => {
  it("a failed read says the list is unavailable, never 'none are set up'", async () => {
    const host = await mount(() => Promise.reject(new Error("Load failed")));
    await settle();
    expect(host.textContent).toBe(UNAVAILABLE);
    expect(host.textContent).not.toContain(NONE);
  });

  it("says nothing while the list is still loading", async () => {
    const host = await mount(() => new Promise(() => {}));
    await settle();
    expect(host.textContent).toBe("");
  });

  it("a loaded, empty list online still says none are set up", async () => {
    const host = await mount(async () => ({ services: [] }));
    await settle();
    expect(host.textContent).toBe(NONE);
  });

  it("offline keeps the unavailable line", async () => {
    const host = await mount(async () => ({ services: [] }), false);
    await settle();
    expect(host.textContent).toBe(UNAVAILABLE);
  });
});
