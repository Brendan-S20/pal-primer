// @vitest-environment happy-dom
//
// The quote and campaign editors create on their first save (quotes.new,
// campaigns.new), so a double tap inside the render before `isPending` lands
// made two drafts. Their `saveM` now fires through useSingleFlight like the
// create forms in #1418. The same editors stay mounted on the edit pages and
// save again and again, so the guard has to let go after each save, whether it
// worked or failed.

import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, useMutation } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { useSingleFlight } from "@/lib/single-flight";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const editors: Array<[string, string[], string[]]> = [
  [
    "quotes/QuoteEditor.tsx",
    ["useSingleFlight(saveM.mutate)", "fireSave(andSend)"],
    ["saveM.mutate("],
  ],
  [
    "campaigns/CampaignEditor.tsx",
    ["useSingleFlight(saveM.mutate)", "onClick={() => fireSave()}"],
    ["saveM.mutate("],
  ],
];

describe("the editors' save fires through useSingleFlight", () => {
  it.each(editors)("%s", (file, uses, bare) => {
    const src = readFileSync(`src/components/${file}`, "utf8");
    for (const u of uses) expect(src).toContain(u);
    for (const b of bare) expect(src).not.toContain(b);
  });
});

describe("a mounted editor saves more than once", () => {
  it("one request per double tap, and the next save goes through after success or failure", async () => {
    const pending: Array<{ ok: () => void; fail: () => void }> = [];
    let fireSave!: (v: boolean) => void;
    // Same shape as the editors: useMutation with its own onSuccess/onError,
    // wrapped once, called with the save's variables only.
    const Editor = () => {
      const saveM = useMutation({
        mutationFn: (_andSend: boolean) =>
          new Promise<{ id: string }>((resolve, reject) =>
            pending.push({ ok: () => resolve({ id: "q1" }), fail: () => reject(new Error("no")) }),
          ),
        onSuccess: () => {},
        onError: () => {},
      });
      fireSave = useSingleFlight(saveM.mutate);
      return null;
    };
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const root = createRoot(document.createElement("div"));
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client: qc }, createElement(Editor)));
    });

    const doubleTap = async (v: boolean) => {
      await act(async () => {
        fireSave(v);
        fireSave(v);
      });
    };

    await doubleTap(false);
    expect(pending).toHaveLength(1);
    await act(async () => pending[0].ok());

    await doubleTap(false);
    expect(pending).toHaveLength(2);
    await act(async () => pending[1].fail());

    await doubleTap(true);
    expect(pending).toHaveLength(3);
    await act(async () => pending[2].ok());

    await doubleTap(false);
    expect(pending).toHaveLength(4);

    await act(async () => root.unmount());
  });
});
