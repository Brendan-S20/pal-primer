// #1465: Start, Complete and Skip on a visit the office had already canceled
// or skipped answered "done", ran the invoice and the notices, and an offline
// replay counted the action in "Synced N". The SQL functions return quietly
// when no row matches (a replayed Complete of a completed visit must stay a
// quiet success), so the server now re-reads the visit and refuses the ones
// the action did not apply to. No migration.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VISIT_ALREADY_RESOLVED } from "@/lib/visit-already-resolved";
import en from "@/lib/i18n/locales/en";

const VISIT = "20000000-0000-4000-8000-000000000001";

const state = vi.hoisted(() => ({
  status: "scheduled" as string,
  readError: false,
  /** The re-read answers with no row at all (row-level security hides the
   *  visit from the caller, or it is gone). */
  hidden: false,
  rpc: [] as string[],
}));

const calls = vi.hoisted(() => ({
  invoice: vi.fn(async () => {}),
  notifySkipped: vi.fn(async () => {}),
  afterStop: vi.fn(async () => {}),
  walkNotDone: vi.fn(async () => {}),
  started: vi.fn(async () => {}),
}));

const db = vi.hoisted(() => ({
  rpc: async (fn: string) => {
    state.rpc.push(fn);
    return { data: fn === "visit_missing_vaccines" ? [] : null, error: null };
  },
  from: () => {
    const q: any = {
      select: () => q,
      eq: () => q,
      in: () => q,
      order: () => q,
      maybeSingle: async () =>
        state.readError
          ? { data: null, error: { message: "read failed" } }
          : { data: state.hidden ? null : { status: state.status }, error: null },
      single: async () => ({ data: null, error: null }),
      then: (res: any, rej: any) => Promise.resolve({ data: [], error: null }).then(res, rej),
    };
    return q;
  },
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate: (d: unknown) => unknown = (d) => d;
    const b: any = {
      middleware: () => b,
      inputValidator: (v: (d: unknown) => unknown) => ((validate = v), b),
      handler:
        (h: (ctx: { data: unknown; context: unknown }) => unknown) =>
        (opts: { data?: unknown } = {}) =>
          h({ data: validate(opts.data), context: { supabase: db, userId: "user-1" } }),
    };
    return b;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({ getRequest: () => null }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: db }));
vi.mock("@/lib/activity.server", () => ({ logActivity: vi.fn(async () => {}) }));
vi.mock("@/lib/visit-activity.server", () => ({ logVisitStarted: calls.started }));
vi.mock("@/lib/visit-completion-invoice.server", () => ({
  invoiceAtCompletionSafely: calls.invoice,
}));
vi.mock("@/lib/field-notify.server", () => ({
  afterStopResolved: calls.afterStop,
  notifyVisitSkipped: calls.notifySkipped,
}));
vi.mock("@/lib/walk-notify.server", () => ({ notifyWalkNotDone: calls.walkNotDone }));
vi.mock("@/lib/training-portal.server", () => ({
  afterLessonSessionChange: vi.fn(async () => {}),
}));
vi.mock("@/lib/completion-block.server", () => ({ completionBlockWarning: async () => null }));
vi.mock("@/lib/email/enqueue.server", () => ({ enqueueAppEmail: vi.fn() }));

const queue = { pending: [] as any[] };

beforeEach(() => {
  state.status = "scheduled";
  state.readError = false;
  state.hidden = false;
  state.rpc = [];
  vi.clearAllMocks();
});

const run = async (kind: "start" | "complete" | "skip") => {
  const m = await import("@/lib/my-day.functions");
  const fn = { start: m.startVisit, complete: m.completeVisit, skip: m.skipVisit }[kind] as any;
  return fn({ data: { visitId: VISIT, ...(kind === "skip" ? { reason: "No answer" } : {}) } });
};

describe("a visit the office closed is refused, not reported done", () => {
  it.each([
    ["start", "canceled"],
    ["start", "skipped"],
    ["complete", "canceled"],
    ["complete", "skipped"],
    ["skip", "canceled"],
    ["skip", "completed"],
  ] as const)("%s on a %s visit throws and runs nothing after the RPC", async (kind, status) => {
    state.status = status;
    await expect(run(kind)).rejects.toThrow(VISIT_ALREADY_RESOLVED);
    expect(calls.invoice).not.toHaveBeenCalled();
    expect(calls.notifySkipped).not.toHaveBeenCalled();
    expect(calls.walkNotDone).not.toHaveBeenCalled();
    expect(calls.started).not.toHaveBeenCalled();
  });

  it("a failed re-read is an error, never a success", async () => {
    state.readError = true;
    await expect(run("complete")).rejects.toThrow("read failed");
    expect(calls.invoice).not.toHaveBeenCalled();
  });
});

// The re-read returns no row (RLS hides the visit, or it is gone). The action
// cannot be called done when nothing confirms it, so each refuses with the
// same code a closed visit gets: nothing after the RPC runs, the screen shows
// closeOut.alreadyResolved, and the offline replay gives the action up.
describe("a re-read that finds no row refuses, never reports done", () => {
  it.each(["start", "complete", "skip"] as const)(
    "%s throws and runs nothing after the RPC",
    async (kind) => {
      state.hidden = true;
      await expect(run(kind)).rejects.toThrow(VISIT_ALREADY_RESOLVED);
      expect(state.rpc).toContain(
        { start: "start_visit", complete: "complete_visit", skip: "skip_visit" }[kind],
      );
      expect(calls.invoice).not.toHaveBeenCalled();
      expect(calls.notifySkipped).not.toHaveBeenCalled();
      expect(calls.walkNotDone).not.toHaveBeenCalled();
      expect(calls.started).not.toHaveBeenCalled();
    },
  );
});

describe("a repeat of the same action stays a quiet success", () => {
  it("Complete on a completed visit", async () => {
    state.status = "completed";
    await expect(run("complete")).resolves.toMatchObject({ ok: true });
  });
  it("Skip on a skipped visit", async () => {
    state.status = "skipped";
    await expect(run("skip")).resolves.toMatchObject({ ok: true });
  });
  it("Start on a started visit", async () => {
    state.status = "in_progress";
    await expect(run("start")).resolves.toMatchObject({ ok: true });
  });
  it("Start on a visit already completed (a late replay)", async () => {
    state.status = "completed";
    await expect(run("start")).resolves.toMatchObject({ ok: true });
  });
});

describe("the offline replay", () => {
  it("gives up an action the server says is already resolved and does not count it synced", async () => {
    vi.resetModules();
    vi.doMock("@/lib/offline/queue", () => ({
      listPending: async () => queue.pending,
      deleteAction: async (id: string) => {
        queue.pending = queue.pending.filter((a) => a.id !== id);
      },
      recordAttempt: async () => 1,
      getPhoto: async () => undefined,
      deletePhoto: async () => {},
    }));
    const { syncQueue } = await import("@/lib/offline/sync");
    queue.pending = [
      { id: "a1", ts: 1, userId: "tech", kind: "complete", visitId: "v1" },
      { id: "a2", ts: 2, userId: "tech", kind: "skip", visitId: "v2", reason: "x", code: "other" },
    ];
    const ok = vi.fn(async () => {});
    const callers = {
      startVisit: ok,
      completeVisit: vi.fn(async () => {
        throw new Error(VISIT_ALREADY_RESOLVED);
      }),
      skipVisit: ok,
      recordVisitPhoto: ok,
      logStationService: ok,
      clockIn: ok,
      clockOut: ok,
    } as any;
    const res = await syncQueue(callers, "tech");
    expect(res.succeeded).toBe(1);
    expect(res.alreadyResolved).toBe(1);
    expect(res.alreadyResolvedVisitIds).toEqual(["v1"]);
    expect(res.failed).toBe(0);
    expect(queue.pending).toEqual([]);
  });
});

describe("the wording", () => {
  it("uses only the sentence that already exists", () => {
    expect(en.closeOut.alreadyResolved).toBe("That visit was already resolved");
  });
});
