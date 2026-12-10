// @vitest-environment happy-dom
//
// #1313: a groomer's notes and a booked add-on's tick were lost with no
// signal. Both were a plain request: the note toasted "Load failed" and was
// gone once the groomer left the card; the tick rolled back. They now go
// through the same offline queue as the care log, start, complete and photos:
//
//   1. Save notes with no signal (or a request that never reaches the server)
//      queues the note and says so in the words the other queued saves use.
//   2. The typed note is still there after leaving the card and coming back.
//   3. A tick with no signal stays ticked, and stays ticked after a remount
//      whose server copy still says the old answer.
//   4. A server refusal is still a refusal: nothing is queued.
//   5. The replay sends both, oldest first, ahead of the completion that bills
//      the add-ons.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import en from "@/lib/i18n/locales/en";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const VISIT = "11111111-1111-4111-8111-111111111111";
const DOG = "22222222-2222-4222-8222-222222222222";
const TEETH = "33333333-3333-4333-8333-333333333333";
const ME = "groomer-a";

type Row = { id: string; ts: number; userId: string; kind: string } & Record<string, unknown>;

const h = vi.hoisted(() => ({
  offline: true,
  store: [] as Row[],
  seq: 0,
  saveNote: vi.fn(async (_a: { data: Record<string, unknown> }): Promise<unknown> => ({
    ok: true,
  })),
  setAddon: vi.fn(async (_a: { data: Record<string, unknown> }): Promise<unknown> => ({
    notDone: [],
  })),
  extras: vi.fn(async (_a: unknown): Promise<unknown> => null),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("sonner", () => ({ toast: { success: h.success, error: h.error } }));
vi.mock("@/lib/pet-groom-notes.functions", () => ({ savePetGroomNote: h.saveNote }));
vi.mock("@/lib/groom-visit-extras.functions", () => ({
  getGroomVisitExtras: h.extras,
  setGroomAddonDone: h.setAddon,
}));
vi.mock("@/lib/offline/connectivity", () => ({ isDefinitelyOffline: () => h.offline }));
vi.mock("@/lib/offline/action-owner", () => ({ resolveOfflineUserId: async () => ME }));
vi.mock("@/lib/offline/last-request", () => ({ recordRequestOutcome: () => {} }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/offline/queue", () => {
  const changed = () => window.dispatchEvent(new Event("offline-queue-change"));
  return {
    enqueueAction: vi.fn(async (a: Record<string, unknown>) => {
      const id = `act-${++h.seq}`;
      h.store.push({ ...a, id, ts: h.seq } as Row);
      changed();
      return id;
    }),
    listPending: vi.fn(async (uid: string) => h.store.filter((a) => a.userId === uid)),
    deleteAction: vi.fn(async (id: string) => {
      h.store = h.store.filter((a) => a.id !== id);
      changed();
    }),
    recordAttempt: vi.fn(async () => 1),
    getPhoto: vi.fn(async () => undefined),
    deletePhoto: vi.fn(async () => {}),
  };
});

beforeAll(async () => {
  await i18next.use(initReactI18next).init({
    lng: "en",
    fallbackLng: "en",
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
});

const { GroomPetPanel } = await import("@/components/my-day/GroomPetPanel");
const { syncQueue } = await import("@/lib/offline/sync");

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let qc: QueryClient;

const flush = async () => {
  for (let i = 0; i < 8; i++) await act(async () => await new Promise((r) => setTimeout(r, 0)));
};

async function mount() {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(GroomPetPanel, {
          visitId: VISIT,
          dogs: [{ id: DOG, name: "Biscuit" }],
          facts: null,
          locale: "en",
          canWrite: true,
        }),
      ),
    );
  });
  await flush();
}

async function unmount() {
  await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
}

const input = (id: string) => document.getElementById(id) as HTMLInputElement | null;

async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const button = (text: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) ?? null;

async function click(el: Element) {
  await act(async () => {
    (el as HTMLElement).click();
  });
  await flush();
}

const checkbox = () => document.getElementById(`addon-${VISIT}-${TEETH}`) as HTMLElement;

beforeEach(() => {
  h.offline = true;
  h.store = [];
  h.seq = 0;
  h.saveNote.mockReset().mockResolvedValue({ ok: true });
  h.setAddon.mockReset().mockResolvedValue({ notDone: [] });
  h.extras.mockReset().mockResolvedValue({
    visitId: VISIT,
    canMark: true,
    addons: [{ addonServiceId: TEETH, name: "Teeth brushing", quantity: 1, done: false }],
    van: { power: false, water: false },
  });
  h.success.mockReset();
  h.error.mockReset();
});

afterEach(unmount);

describe("groom notes with no signal", () => {
  it("are queued, said in the words the other queued saves use, and not sent", async () => {
    await mount();
    await type(input(`blade-${VISIT}-${DOG}`)!, "#7F");
    await type(input(`style-${VISIT}-${DOG}`)!, "Teddy");
    await click(button("Save notes")!);

    expect(h.saveNote).not.toHaveBeenCalled();
    expect(h.error).not.toHaveBeenCalled();
    expect(h.success).toHaveBeenCalledWith(en.pay.queuedToast);
    expect(h.store).toEqual([
      expect.objectContaining({
        kind: "groom_note",
        userId: ME,
        visitId: VISIT,
        dogId: DOG,
        blade: "#7F",
        style: "Teddy",
        problems: "",
      }),
    ]);
    expect(host!.textContent).toContain(en.sit.queued);
  });

  it("are queued when the request never reaches the server, never a 'Load failed' toast", async () => {
    h.offline = false;
    h.saveNote.mockRejectedValue(new TypeError("Load failed"));
    await mount();
    await type(input(`blade-${VISIT}-${DOG}`)!, "#10");
    await click(button("Save notes")!);

    expect(h.saveNote).toHaveBeenCalledTimes(1);
    expect(h.error).not.toHaveBeenCalled();
    expect(h.success).toHaveBeenCalledWith(en.pay.queuedToast);
    expect(h.store.map((a) => a.kind)).toEqual(["groom_note"]);
  });

  it("are still in the boxes after leaving the card and coming back", async () => {
    await mount();
    await type(input(`blade-${VISIT}-${DOG}`)!, "#7F");
    await type(
      document.getElementById(`problems-${VISIT}-${DOG}`) as HTMLTextAreaElement,
      "Nipped at the ears",
    );
    await click(button("Save notes")!);
    await unmount();

    await mount();
    expect(input(`blade-${VISIT}-${DOG}`)!.value).toBe("#7F");
    expect((document.getElementById(`problems-${VISIT}-${DOG}`) as HTMLTextAreaElement).value).toBe(
      "Nipped at the ears",
    );
  });

  it("a second save replaces the one waiting, and a live save drops it", async () => {
    await mount();
    await type(input(`blade-${VISIT}-${DOG}`)!, "#7F");
    await click(button("Save notes")!);
    await type(input(`blade-${VISIT}-${DOG}`)!, "#5");
    await click(button("Save notes")!);
    expect(h.store).toEqual([expect.objectContaining({ kind: "groom_note", blade: "#5" })]);

    h.offline = false;
    await type(input(`blade-${VISIT}-${DOG}`)!, "#4");
    await click(button("Save notes")!);
    expect(h.saveNote).toHaveBeenCalledTimes(1);
    expect(h.success).toHaveBeenLastCalledWith(en.groom.notesSaved);
    expect(h.store).toEqual([]);
  });

  it("a server refusal is still a refusal: nothing is queued", async () => {
    h.offline = false;
    h.saveNote.mockRejectedValue(new Error("Not allowed for this groom"));
    await mount();
    await type(input(`blade-${VISIT}-${DOG}`)!, "#7F");
    await click(button("Save notes")!);

    expect(h.store).toEqual([]);
    expect(h.error).toHaveBeenCalledTimes(1);
    expect(h.success).not.toHaveBeenCalled();
  });
});

describe("an add-on ticked off with no signal", () => {
  it("is queued, stays ticked, and is said in the care log's queued words", async () => {
    await mount();
    expect(checkbox().getAttribute("aria-checked")).toBe("false");
    await click(checkbox());

    expect(h.setAddon).not.toHaveBeenCalled();
    expect(h.error).not.toHaveBeenCalled();
    expect(h.success).toHaveBeenCalledWith(en.sit.loggedQueued);
    expect(h.store).toEqual([
      expect.objectContaining({
        kind: "groom_addon",
        userId: ME,
        visitId: VISIT,
        addonServiceId: TEETH,
        done: true,
      }),
    ]);
    expect(checkbox().getAttribute("aria-checked")).toBe("true");
    expect(checkbox().closest("label")!.textContent).toContain(en.sit.queued);
  });

  it("stays ticked after leaving the card, while the server copy still says not done", async () => {
    await mount();
    await click(checkbox());
    await unmount();

    await mount();
    // Read fresh from the server, which still says not done.
    expect(h.extras.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(checkbox().getAttribute("aria-checked")).toBe("true");
  });

  it("does not roll back when the request never reaches the server", async () => {
    h.offline = false;
    h.setAddon.mockRejectedValue(new TypeError("Failed to fetch"));
    await mount();
    await click(checkbox());

    expect(h.error).not.toHaveBeenCalled();
    expect(checkbox().getAttribute("aria-checked")).toBe("true");
    expect(h.store.map((a) => a.kind)).toEqual(["groom_addon"]);
  });

  it("a server refusal still rolls back and queues nothing", async () => {
    h.offline = false;
    h.setAddon.mockRejectedValue(new Error("This groom is finished"));
    await mount();
    await click(checkbox());

    expect(h.store).toEqual([]);
    expect(h.error).toHaveBeenCalledTimes(1);
    expect(checkbox().getAttribute("aria-checked")).toBe("false");
  });
});

describe("the replay", () => {
  it("sends the notes and the tick, oldest first, before the completion that bills add-ons", async () => {
    h.store = [
      {
        id: "a1",
        ts: 1,
        userId: ME,
        kind: "groom_note",
        visitId: VISIT,
        dogId: DOG,
        blade: "#7F",
        style: "Teddy",
        problems: "",
      },
      {
        id: "a2",
        ts: 2,
        userId: ME,
        kind: "groom_addon",
        visitId: VISIT,
        addonServiceId: TEETH,
        done: false,
      },
      { id: "a3", ts: 3, userId: ME, kind: "complete", visitId: VISIT },
    ];
    const order: string[] = [];
    const callers = {
      completeVisit: vi.fn(async () => void order.push("complete")),
      savePetGroomNote: vi.fn(async () => void order.push("groom_note")),
      setGroomAddonDone: vi.fn(async () => void order.push("groom_addon")),
    };
    const res = await syncQueue(callers as never, ME);

    expect(order).toEqual(["groom_note", "groom_addon", "complete"]);
    expect(res.succeeded).toBe(3);
    expect(callers.savePetGroomNote).toHaveBeenCalledWith({
      data: { visitId: VISIT, dogId: DOG, blade: "#7F", style: "Teddy", problems: "" },
    });
    expect(callers.setGroomAddonDone).toHaveBeenCalledWith({
      data: { visitId: VISIT, addonServiceId: TEETH, done: false },
    });
    expect(h.store).toEqual([]);
  });
});
