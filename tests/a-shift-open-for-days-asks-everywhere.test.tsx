// @vitest-environment happy-dom
//
// #1011 C2: the owner's clock read "On the clock · 107h 47m". My Day asked at
// 12 hours (#438), but only with Clock out and only on My Day, which an owner
// working from the office pages never opens. Brendan picked option (a) on
// 2026-12-10: after 12 hours, ASK to clock out or confirm still working. No
// auto clock-out, no timesheet rewrite.
//
// So: the question now offers "Still working", which puts it away for 4 hours
// on this device and leaves the shift exactly as it was, and the signed-in
// layout asks on every page other than My Day.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  clockOut: vi.fn(async () => ({ clock: undefined })),
  success: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    success: h.success,
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
  }),
}));
vi.mock("@/lib/time-clock.functions", () => ({
  getMyClock: vi.fn(() => new Promise(() => {})),
  clockIn: vi.fn(),
  clockOut: h.clockOut,
}));
vi.mock("@/lib/offline/useQueuedClock", () => ({ useQueuedClock: () => [] }));
vi.mock("@/lib/haptics", () => ({ haptic: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));

import "@/lib/i18n";
import { MY_CLOCK_QUERY_KEY, StillWorkingPrompt } from "@/components/TimeClock";
import {
  isStillWorkingSnoozed,
  snoozedUntil,
  snoozeStillWorking,
  STILL_WORKING_SNOOZE_MINUTES,
} from "@/lib/still-working-snooze";
import { LONG_SHIFT_PROMPT_MINUTES } from "@/lib/time-clock";

const HOUR = 3_600_000;
const read = (f: string) => readFileSync(join(process.cwd(), f), "utf8");

function memoryStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

describe("Still working puts the question away, on this device, per shift", () => {
  it("snoozes for 4 hours and then asks again", () => {
    const s = memoryStore();
    const now = Date.parse("2026-12-10T06:00:00Z");
    expect(STILL_WORKING_SNOOZE_MINUTES).toBe(240);
    expect(isStillWorkingSnoozed("shift-1", now, s)).toBe(false);
    const until = snoozeStillWorking("shift-1", now, s);
    expect(until).toBe(now + 4 * HOUR);
    expect(snoozedUntil("shift-1", s)).toBe(until);
    expect(isStillWorkingSnoozed("shift-1", now + 4 * HOUR - 1, s)).toBe(true);
    expect(isStillWorkingSnoozed("shift-1", now + 4 * HOUR, s)).toBe(false);
  });

  it("a new shift is asked about afresh", () => {
    const s = memoryStore();
    const now = Date.now();
    snoozeStillWorking("shift-1", now, s);
    expect(isStillWorkingSnoozed("shift-2", now, s)).toBe(false);
  });

  it("a broken or missing store never hides the question", () => {
    const throwing = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {},
    };
    expect(isStillWorkingSnoozed("x", Date.now(), throwing)).toBe(false);
    expect(isStillWorkingSnoozed("x", Date.now(), null)).toBe(false);
    expect(() => snoozeStillWorking("x", Date.now(), throwing)).not.toThrow();
    const junk = memoryStore();
    junk.setItem("houndstack:still-working-snooze:x", "soon");
    expect(isStillWorkingSnoozed("x", Date.now(), junk)).toBe(false);
  });
});

describe("the prompt", () => {
  let root: Root | null = null;
  let host: HTMLElement;

  beforeEach(() => {
    window.localStorage.clear();
    h.success.mockClear();
    h.clockOut.mockClear();
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
  });

  function draw(hoursOpen: number) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const clockIn = new Date(Date.now() - hoursOpen * HOUR).toISOString();
    qc.setQueryData(MY_CLOCK_QUERY_KEY, {
      staff: { id: "s-owner" },
      timezone: "America/Detroit",
      today: "2026-12-10",
      visitsCompletedToday: 0,
      entries: [{ id: "shift-owner", staff_id: "s-owner", clock_in: clockIn, clock_out: null }],
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        createElement(QueryClientProvider, { client: qc }, createElement(StillWorkingPrompt)),
      ),
    );
  }

  const prompt = () => host.querySelector("[data-still-working]");
  const button = (a: string) =>
    host.querySelector<HTMLButtonElement>(`[data-still-working-action="${a}"]`);

  it("is not drawn before 12 hours", () => {
    draw(LONG_SHIFT_PROMPT_MINUTES / 60 - 0.5);
    expect(prompt()).toBeNull();
  });

  it("at 107 hours asks, with Still working and Clock out", () => {
    draw(107.8);
    expect(prompt()?.textContent).toContain(
      "You have been clocked in for 107 hours. Still working?",
    );
    expect(button("snooze")?.textContent).toBe("Still working");
    expect(button("clock-out")?.textContent).toBe("Clock out");
  });

  it("Still working hides it without touching the shift", () => {
    draw(13);
    act(() => button("snooze")!.click());
    expect(prompt()).toBeNull();
    expect(h.clockOut).not.toHaveBeenCalled();
    expect(h.success).toHaveBeenCalledWith("Got it. We'll ask again in 4 hours.");
    expect(isStillWorkingSnoozed("shift-owner", Date.now())).toBe(true);
  });

  it("Clock out is the only thing that closes the shift", async () => {
    draw(13);
    await act(async () => button("clock-out")!.click());
    expect(h.clockOut).toHaveBeenCalledTimes(1);
  });
});

describe("where it is asked", () => {
  it("every signed-in page other than My Day, which draws its own", () => {
    const layout = read("src/routes/_authenticated/route.tsx");
    expect(layout).toMatch(/\{!isMyDay && <StillWorkingPrompt className="mb-4" \/>\}/);
    expect(read("src/routes/_authenticated/my-day.tsx")).toMatch(/<StillWorkingPrompt \/>/);
  });

  it("nothing in this change writes to the database", () => {
    const snooze = read("src/lib/still-working-snooze.ts");
    expect(snooze).not.toMatch(/supabase|createServerFn|fetch\(/);
  });

  it("every language has the new strings", () => {
    for (const lang of ["en", "es", "ar", "zh"]) {
      const file = read(`src/lib/i18n/locales/${lang}.ts`);
      expect(file, lang).toMatch(/stillWorkingYes:/);
      expect(file, lang).toMatch(/stillWorkingSnoozed_other:/);
    }
  });
});
