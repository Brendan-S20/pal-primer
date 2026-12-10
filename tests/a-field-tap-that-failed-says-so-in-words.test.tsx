// @vitest-environment happy-dom
//
// #1308, #1309, #1310. Three things a tech or a dispatcher meets in the field
// that failed without saying so in words (field bug sweep on 580dddf9):
//
//   * The visit drawer behind a map pin spun forever when its read failed:
//     `isLoading || !v` — an errored query is no longer loading and still has
//     no visit. It now says "Couldn't load this visit." with Retry, the
//     shared LoadError every money surface already uses.
//   * "Show my location" on the phone app spun forever when the location
//     plugin rejected before the fix was asked for (Android rejects
//     checkPermissions() with Location switched off). getPositionNative now
//     always answers, so the map's existing message shows.
//   * Groom notes, groom add-ons, the sit care log, the time clock, the
//     expense sheet and the close-out dialog put `e.message` straight into a
//     toast. A refused input showed the validator's JSON (#608). Each now goes
//     through readableError with wording the app already has.
//
// Against 580dddf9 every block fails.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { join } from "node:path";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const getVisitDetail = vi.fn();
const checkPermissions = vi.fn();
const isNativePlatform = vi.fn(() => false);

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => isNativePlatform(), getPlatform: () => "android" },
  registerPlugin: () => ({}),
}));
vi.mock("@capacitor/geolocation", () => ({
  Geolocation: {
    checkPermissions: (...a: unknown[]) => checkPermissions(...a),
    requestPermissions: vi.fn(),
    getCurrentPosition: vi.fn(),
  },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/lib/visits.functions", () => ({
  getVisitDetail: (...a: unknown[]) => getVisitDetail(...a),
  completeVisitFromOffice: vi.fn(),
  cancelVisitFromOffice: vi.fn(),
  deleteVisitPhotoFromOffice: vi.fn(),
  reassignVisit: vi.fn(),
  rescheduleVisitFromOffice: vi.fn(),
  setVisitRoutePinned: vi.fn(),
  listStaff: vi.fn(async () => ({ staff: [] })),
}));
vi.mock("@/lib/dogs.functions", () => ({ addDog: vi.fn(), setDogDna: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
}));
vi.mock("@/hooks/useStartPoints", () => ({ useStartPoints: () => [] }));
vi.mock("@/hooks/useOrgToday", () => ({
  useOrgTimezone: () => "America/Detroit",
  useOrgToday: () => "2026-12-10",
}));
vi.mock("@/hooks/useDistanceUnit", () => ({ useDistanceUnit: () => "mi" }));
vi.mock("@/hooks/useMyRole", () => ({
  usePermissions: () => ({ can: () => true, role: "owner" }),
}));
vi.mock("@/components/CommercialOnly", () => ({ useServiceLines: () => ({ petWaste: true }) }));
vi.mock("@/components/DogCapWarning", () => ({ useDogCapWarning: () => ({ run: vi.fn() }) }));
vi.mock("@/components/CompletionBlockWarning", () => ({
  useCompletionBlockWarning: () => ({ check: vi.fn(), dialog: null }),
}));
vi.mock("@/components/OfficeCompleteOverride", () => ({
  completeFromOffice: vi.fn(),
  useOfficeCompleteOverride: () => ({ run: vi.fn(), dialog: null }),
}));
// Children that read on their own; none renders before the visit has loaded.
vi.mock("@/components/agreements/UnsignedNotice", () => ({ ClientUnsignedNotice: () => null }));
vi.mock("@/components/training/TrainingProgressPanel", () => ({
  TrainingProgressPanel: () => null,
  TrainingSessionBadge: () => null,
}));
vi.mock("@/components/training/LessonSessionUse", () => ({ LessonSessionUse: () => null }));
vi.mock("@/components/training/lessonClashWarning", () => ({ warnLessonClashes: vi.fn() }));
vi.mock("@/components/training/ClientCalledAtField", () => ({
  ClientCalledAtField: () => null,
  clientCalledAtIso: vi.fn(),
  nowAsCalledAt: vi.fn(),
}));
vi.mock("@/components/CompletedVisitActions", () => ({ CompletedVisitActions: () => null }));
vi.mock("@/components/VisitChecklistAnswers", () => ({ VisitChecklistAnswers: () => null }));
vi.mock("@/lib/offline/useOfflineVisitActions", () => ({ useOfflineVisitActions: () => ({}) }));
vi.mock("@/hooks/useSignedUrl", () => ({ useSignedUrl: () => null }));
vi.mock("@/components/ConfirmDialog", () => ({
  useConfirmDialog: () => ({ confirm: vi.fn(), dialog: null }),
}));

let root: Root | null = null;
let host: HTMLElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  getVisitDetail.mockReset();
  checkPermissions.mockReset();
  isNativePlatform.mockReset();
  isNativePlatform.mockReturnValue(false);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

async function settle(times = 6) {
  for (let i = 0; i < times; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

describe("the visit drawer behind a map pin", () => {
  it("says it could not load the visit and offers Retry instead of spinning", async () => {
    getVisitDetail.mockRejectedValue(new Error("TypeError: Load failed"));
    const { VisitDetailDrawer } = await import("@/components/VisitDetailDrawer");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    root = createRoot(host);
    await act(async () => {
      root!.render(
        createElement(
          QueryClientProvider,
          { client: qc },
          createElement(VisitDetailDrawer, { visitId: "v1", onOpenChange: () => {} }),
        ),
      );
    });
    await settle();
    const text = document.body.textContent ?? "";
    expect(text).toContain("Couldn't load this visit.");
    expect(text).not.toContain("Load failed");
    const retry = [...document.querySelectorAll("button")].find((b) =>
      /Retry/.test(b.textContent ?? ""),
    );
    expect(retry).toBeTruthy();
    const before = getVisitDetail.mock.calls.length;
    await act(async () => retry!.click());
    await settle();
    expect(getVisitDetail.mock.calls.length).toBeGreaterThan(before);
  });
});

describe("Show my location on the phone app", () => {
  it("answers 'unavailable' when the plugin rejects before the fix", async () => {
    isNativePlatform.mockReturnValue(true);
    checkPermissions.mockRejectedValue(new Error("Location services are not enabled"));
    const { getPositionNative } = await import("@/lib/native");
    await expect(getPositionNative()).resolves.toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("field toasts never print a raw error", () => {
  const src = (p: string) => readFileSync(join(__dirname, "..", "src", p), "utf8");
  const files = [
    "components/my-day/GroomPetPanel.tsx",
    "components/my-day/GroomVisitExtras.tsx",
    "components/my-day/SitParts.tsx",
    "components/TimeClock.tsx",
    "components/LogExpenseSheet.tsx",
    "components/CloseOutOpenVisits.tsx",
  ];
  for (const f of files) {
    it(`${f} sends every failure through readableError`, () => {
      const s = src(f);
      expect(s).not.toMatch(/toast\.error\(\s*\(?\s*(e|err)\b[^)]*\.message/);
      expect(s).not.toMatch(/toast\.error\(\s*e instanceof Error \? e\.message/);
      expect(s).not.toMatch(/setError\(\s*e\.message\s*\)/);
      expect(s).toContain('from "@/lib/readable-error"');
    });
  }
});
