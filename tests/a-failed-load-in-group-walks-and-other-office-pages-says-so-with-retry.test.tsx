/* eslint-disable @typescript-eslint/no-explicit-any -- module mocks stand in for query and server-fn types */
// Schedule → Group walks: a failed read says "Couldn't load group walks." with
// a Retry. It does not print the server's text ("PGRST301: JWT expired").
import React, { createElement } from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start", () => ({
  useServerFn: (f: any) => f,
  createServerFn: () => {
    const b: any = { middleware: () => b, inputValidator: () => b, handler: () => vi.fn() };
    return b;
  },
  createMiddleware: () => ({ server: () => ({}) }),
  createServerOnlyFn: (f: any) => f,
  createIsomorphicFn: () => ({ server: () => ({ client: (f: any) => f }) }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useQuery: () => ({
    isLoading: false,
    isPending: false,
    isError: true,
    isFetching: false,
    data: undefined,
    error: new Error("PGRST301: JWT expired"),
    refetch: vi.fn(),
  }),
}));
vi.mock("@/components/CommercialOnly", () => ({
  useServiceLines: () => ({ lines: ["dog_walking"], known: true }),
}));
vi.mock("@/components/client-detail/ServicePicker", () => ({
  useOrgServices: () => ({
    services: [
      { id: "svc", name: "Pack walk", active: true, service_line: "dog_walking", max_dogs: 6 },
    ],
  }),
}));
vi.mock("@/components/DogCapWarning", () => ({
  useDogCapWarning: () => ({ run: vi.fn(), dialog: null }),
}));

describe("group walks whose load failed", () => {
  it("says Couldn't load group walks, with Retry, not the server text", async () => {
    vi.stubGlobal("React", React);
    const { GroupWalksPanel } = await import("@/components/routes/GroupWalksPanel");
    const html = renderToStaticMarkup(
      createElement(GroupWalksPanel, { day: "2026-12-10", staff: [], onChanged: () => {} }),
    );
    expect(html).toContain("Couldn&#x27;t load group walks.");
    expect(html).toContain("Retry");
    expect(html).not.toContain("JWT");
    expect(html).not.toContain("No group walks for this day.");
  });
});

// The sweep after #1336 and #1353: signed-in office and field spots that
// printed the server's text, or showed an empty state, when a read failed.
// Each reader here only ever throws database or validator text, so nothing a
// person was meant to read is hidden.
const spots: [string, RegExp, string][] = [
  [
    "src/components/SetupLinePrices.tsx",
    /\(vaccinesQ\.error as Error\)\.message/,
    "your grooming setup",
  ],
  [
    "src/components/settings/TrainingPackagesCard.tsx",
    /\{q\.error\.message\}/,
    "training packages",
  ],
  ["src/components/settings/TrainingSkillsCard.tsx", /\{q\.error\.message\}/, "skills"],
  [
    "src/components/client-detail/PlanAtSetPriceDrawer.tsx",
    /\(price\.error as Error\)\.message/,
    "the set price",
  ],
  ["src/routes/_authenticated/clients.$clientId.tsx", /\(error as Error\)\.message/, "this client"],
  ["src/routes/_authenticated/timesheets.tsx", /could not be loaded: \{/, "the timesheet"],
  ["src/components/BookGroomDialog.tsx", /\(error as Error\)\.message/, "the booking options"],
  [
    "src/routes/_authenticated/settings.referrals.tsx",
    /\(error as Error\)\.message/,
    "your referral program",
  ],
  ["src/routes/_authenticated/messages.tsx", /^(?![\s\S]*\berror\b)/, "your conversations"],
  [
    "src/components/client-detail/ActivityTab.tsx",
    /^(?![\s\S]*\berror\b)/,
    "this client's activity",
  ],
];

describe("other signed-in reads that failed", () => {
  it.each(spots)("%s: no raw message; LoadError with a Retry", (file, raw, what) => {
    const src = readFileSync(file, "utf8");
    expect(src).not.toMatch(raw);
    expect(src).toContain("<LoadError");
    expect(src).toContain(`what="${what}"`);
    expect(src).toMatch(/onRetry=/);
  });

  it.each([
    ["src/components/WeatherPopover.tsx", /query\.error\.message/, "Couldn't load the forecast."],
    ["src/components/WeatherStrip.tsx", /analyze\.error as Error/, "Couldn't check the weather."],
    [
      "src/routes/_authenticated/imports.$batchId.tsx",
      /\(error as Error\)/,
      "This import could not be loaded.",
    ],
  ])("%s: keeps its own sentence and drops the server text", (file, raw, sentence) => {
    const src = readFileSync(file, "utf8");
    expect(src).not.toMatch(raw);
    expect(src).toContain(sentence);
  });
});
