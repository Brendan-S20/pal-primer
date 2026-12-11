// @vitest-environment happy-dom
//
// The quote editor MOUNTED, with its buttons clicked, rather than its source
// read. "Save draft" and "Save and send" both go through useSingleFlight, so:
//
//   - two taps on Save draft inside one render send one save;
//   - Save draft then Save and send inside one render send one save, and no
//     send (the first tap won);
//   - once a save lands, or fails, the next tap saves again: the editor stays
//     mounted on quotes.$quoteId and is saved many times in one visit.
//
// The server functions are stubs that hold each save open until the test
// answers it; everything else is the real editor.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Held = { ok: () => void; fail: () => void };
const server = vi.hoisted(() => ({
  saves: [] as Array<{ ok: () => void; fail: () => void }>,
  sends: 0,
}));

vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/clients.functions", () => ({ listClients: vi.fn(), searchClients: vi.fn() }));
vi.mock("@/lib/quotes.functions", () => ({
  saveQuoteDraft: () =>
    new Promise((resolve, reject) =>
      server.saves.push({
        ok: () => resolve({ id: QUOTE }),
        fail: () => reject(new Error("The server said no.")),
      }),
    ),
  sendQuote: async () => {
    server.sends += 1;
    return { emailed: true, reason: null, recipient: "marisol@example.com" };
  },
}));
vi.mock("@/lib/first-cleanup.functions", () => ({ getFirstCleanupPricing: vi.fn() }));
vi.mock("@/lib/quote-pricing.functions", () => ({ getQuotePricing: vi.fn() }));

import { QuoteEditor, type QuoteEditorValues } from "@/components/quotes/QuoteEditor";

const CLIENT = "c0000000-0000-4000-8000-000000000001";
const QUOTE = "q0000000-0000-4000-8000-000000000001";

const VALUES: QuoteEditorValues = {
  mode: "client",
  clientId: CLIENT,
  prospectName: "",
  prospectEmail: "",
  prospectPhone: "",
  leadId: null,
  title: "Weekly yard service",
  message: "",
  validUntil: "2026-12-31",
  deposit: "",
  lines: [
    {
      key: "line-1",
      description: "Weekly visit, 2 dogs",
      quantity: "1",
      price: "30.00",
      recurring: true,
    },
  ],
};

let host: HTMLDivElement;
let root: Root;
let saved: string[];

beforeEach(async () => {
  server.saves.length = 0;
  server.sends = 0;
  saved = [];
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } },
  });
  qc.setQueryData(["first-cleanup-pricing"], { pricing: null, zones: [] });
  qc.setQueryData(["client-search", "id", CLIENT], {
    clients: [
      {
        id: CLIENT,
        display_name: "Marisol Whitfield-Ramirez",
        active: true,
        primary_email: null,
        primary_phone: null,
        street: null,
      },
    ],
  });
  qc.setQueryData(["quote-pricing", CLIENT, null], null);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(QuoteEditor, {
          initial: VALUES,
          quoteId: QUOTE,
          today: "2026-12-10",
          onSaved: (id: string) => saved.push(id),
        }),
      ),
    );
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const button = (label: string) => {
  const b = [...host.querySelectorAll("button")].find((x) => x.textContent?.trim() === label);
  if (!b) throw new Error(`no "${label}" button`);
  return b;
};
const answer = async (held: Held, how: "ok" | "fail") => {
  await act(async () => {
    held[how]();
    // Let TanStack finish settling (its notifications run on a 0ms timer), as
    // it has long before a person's next tap.
    await new Promise((r) => setTimeout(r, 20));
  });
};

describe("the mounted quote editor saves once per tap", () => {
  it("two taps on Save draft in one render send one save", async () => {
    await act(async () => {
      button("Save draft").click();
      button("Save draft").click();
    });
    expect(server.saves).toHaveLength(1);
    await answer(server.saves[0], "ok");
    expect(saved).toEqual([QUOTE]);
  });

  it("Save draft then Save and send in one render send one save and no send", async () => {
    await act(async () => {
      button("Save draft").click();
      button("Save and send").click();
    });
    expect(server.saves).toHaveLength(1);
    await answer(server.saves[0], "ok");
    expect(server.sends).toBe(0);
    expect(saved).toEqual([QUOTE]);
  });

  it("saves again after a save lands, after one fails, and Save and send still sends", async () => {
    await act(async () => button("Save draft").click());
    expect(server.saves).toHaveLength(1);
    await answer(server.saves[0], "ok");

    await act(async () => button("Save draft").click());
    expect(server.saves).toHaveLength(2);
    await answer(server.saves[1], "fail");
    expect(saved).toEqual([QUOTE]);

    await act(async () => {
      button("Save and send").click();
      button("Save and send").click();
    });
    expect(server.saves).toHaveLength(3);
    await answer(server.saves[2], "ok");
    expect(server.sends).toBe(1);

    await act(async () => button("Save draft").click());
    expect(server.saves).toHaveLength(4);
    await answer(server.saves[3], "ok");
    expect(saved).toEqual([QUOTE, QUOTE, QUOTE]);
  });
});
