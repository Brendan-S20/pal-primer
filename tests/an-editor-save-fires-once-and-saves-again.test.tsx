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
import { describe, expect, it, vi } from "vitest";
import { useSingleFlight } from "@/lib/single-flight";
import { CampaignEditor } from "@/components/campaigns/CampaignEditor";
import type { CampaignRow } from "@/lib/campaigns.functions";

// The real CampaignEditor with its server calls stubbed. Every draft save is
// held open until the test answers it; Send's confirm says no, so only the
// save before it runs.
const saves = vi.hoisted(() => [] as Array<() => void>);
vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<object>()),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<object>()),
  useNavigate: () => () => {},
}));
vi.mock("@/components/ConfirmDialog", () => ({
  useConfirmDialog: () => ({ confirm: async () => false, dialog: null }),
}));
vi.mock("@/lib/campaigns.functions", () => ({
  saveCampaignDraft: () => new Promise((resolve) => saves.push(() => resolve({ id: "c1" }))),
  getCampaignAudience: async () => ({
    recipients: 3,
    matched: 3,
    excluded: 0,
    overCap: false,
    tags: [],
    activeCount: 3,
    inactiveCount: 0,
  }),
  previewCampaignEmail: async () => ({ html: "" }),
  sendCampaign: async () => ({ outcome: "started", queued: 3 }),
  deleteCampaignDraft: async () => ({}),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const editors: Array<[string, string[], string[]]> = [
  [
    "quotes/QuoteEditor.tsx",
    ["useSingleFlight(saveM.mutate)", "fireSave(andSend)"],
    ["saveM.mutate("],
  ],
  [
    "campaigns/CampaignEditor.tsx",
    ["saving.current = false;", "if (saving.current) return;", "onClick={() => fireSave()}"],
    ["onClick={() => saveM.mutate()}", "useSingleFlight(saveM.mutate)"],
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

describe("Save draft then Send in the same moment", () => {
  it("leaves Save draft working once both saves have landed", async () => {
    const campaign = {
      id: "c1",
      status: "draft",
      subject: "Spring deep clean",
      heading: "Spring",
      body: "Twenty dollars off.",
      buttonLabel: null,
      buttonUrl: null,
      audience: { kind: "active" },
      audienceLabel: "Active clients",
      recipientCount: null,
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
      sentAt: null,
      completedAt: null,
      stats: null,
    } as unknown as CampaignRow;
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client: qc },
          createElement(CampaignEditor, { campaign, contactAddress: "1 Main St, Troy MI" }),
        ),
      );
    });
    const button = (re: RegExp) =>
      [...host.querySelectorAll("button")].find((b) => re.test(b.textContent ?? ""))!;
    const subject = host.querySelector<HTMLInputElement>("#campaign-subject")!;
    const type = async (v: string) => {
      await act(async () => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        set.call(subject, v);
        subject.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };

    await type("Spring deep clean, $20 off");
    expect(button(/^Send to 3$/).disabled).toBe(false);
    // Both taps land before either button re-renders as busy.
    await act(async () => {
      button(/^Save draft$/).click();
      button(/^Send to 3$/).click();
    });
    // One save between them: Send does not start a second while Save
    // draft's is in flight (on campaigns.new that was a second draft).
    expect(saves).toHaveLength(1);
    await act(async () => {
      for (const answer of saves) answer();
    });

    await type("Spring deep clean, $25 off");
    const save = button(/^Save draft$/);
    expect(save.disabled).toBe(false);
    await act(async () => save.click());
    expect(saves).toHaveLength(2);
    await act(async () => saves[1]());

    // Send's own save, then Save draft again: still free afterwards.
    await type("Spring deep clean, $30 off");
    await act(async () => button(/^Send to 3$/).click());
    expect(saves).toHaveLength(3);
    await act(async () => saves[2]());
    await type("Spring deep clean, $35 off");
    await act(async () => button(/^Save draft$/).click());
    expect(saves).toHaveLength(4);

    await act(async () => root.unmount());
    host.remove();
  });
});
