// #1318: a clock-out that saved was reported as failed when the day-summary
// re-read threw. #1319: Timesheets printed raw error text on load and save,
// with no Retry. The server function runs for real with a stub database; the
// screens are pinned in source (the repo has no DOM renderer).

import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const state = vi.hoisted(() => ({ rpcs: [] as string[] }));

const db = {
  rpc: async (fn: string) => (state.rpcs.push(fn), { data: "entry-1", error: null }) as any,
  // Every read of the day fails: the staff lookup errors.
  from: () => {
    const api: any = {
      select: () => api,
      eq: () => api,
      maybeSingle: async () => ({ data: null, error: { message: "read failed" } }),
    };
    return api;
  },
};

vi.mock("@tanstack/react-start", () => ({
  createServerOnlyFn: (fn: unknown) => fn,
  createServerFn: () => {
    let validate: (d: unknown) => unknown = (d) => d;
    const b: any = {
      middleware: () => b,
      inputValidator: (v: (d: unknown) => unknown) => ((validate = v), b),
      handler:
        (h: (ctx: { data: unknown; context: unknown }) => unknown) =>
        (opts: { data?: unknown } = {}) =>
          h({ data: validate(opts.data), context: { supabase: db, userId: "u1" } }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/live-activity-action.server", () => ({ revokeActionTokens: async () => {} }));
vi.mock("@/lib/caller-lookup.server", () => ({ isSharingLookups: () => false }));

const read = (p: string) => readFileSync(join(import.meta.dirname, "..", p), "utf8");

beforeEach(() => {
  state.rpcs.length = 0;
});

describe("#1318: the clock-out saved, so the tap succeeds", () => {
  it("returns the id and no summary when the day re-read throws", async () => {
    const { clockOut } = await import("@/lib/time-clock.functions");
    const res = await (clockOut as any)({ data: {} });
    expect(state.rpcs).toEqual(["clock_out"]);
    expect(res).toEqual({ id: "entry-1", clock: null });
  });

  it("still fails when the clock-out itself is refused", async () => {
    const orig = db.rpc;
    db.rpc = async () => ({ data: null, error: { message: "no" } }) as any;
    const { clockOut } = await import("@/lib/time-clock.functions");
    await expect((clockOut as any)({ data: {} })).rejects.toThrow("no");
    db.rpc = orig;
  });

  it("the sheet says 'clocked out' for a live save with no summary, and refetches", () => {
    const src = read("src/components/TimeClock.tsx");
    expect(src).toMatch(
      /\} else if \(!queued\) \{[\s\S]*?toast\.success\(t\("clock\.clockedOut"\)/,
    );
    expect(src).toMatch(/if \(!queued\) await qc\.invalidateQueries/);
  });
});

describe("#1319: Timesheets load and save errors", () => {
  const src = read("src/routes/_authenticated/timesheets.tsx");
  it("load failure uses LoadError with Retry, not the raw message", () => {
    expect(src).toContain(
      '<LoadError what="the timesheet" onRetry={() => refetch()} retrying={isFetching} />',
    );
    expect(src).not.toContain("could not be loaded:");
  });
  it("save failure goes through readableError with the existing fallback", () => {
    expect(src).toContain('toast.error(readableError(e, "Could not save the time entry"))');
    expect(src).not.toMatch(/toast\.error\(e instanceof Error \? e\.message/);
  });
});
