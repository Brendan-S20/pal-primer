import os from "node:os";
import { execFile } from "node:child_process";

/**
 * What to keep when a page freezes (#813), so a second occurrence tells the
 * app's fault from a starved runner. Diagnostics only: nothing here decides
 * whether a test passes, and nothing here may delay or replace the freeze
 * error. Every source is time-capped and every failure is swallowed.
 *
 * Kept free of Playwright runtime imports so vitest can run it.
 */

/** Total time the capture may add to a failure that already took 10s+. */
export const EVIDENCE_CAP_MS = 4_000;

export type EvidenceSources = Record<string, () => Promise<unknown>>;

const settleWithin = <T>(p: Promise<T>, ms: number) =>
  new Promise<{ ok: true; value: T } | { ok: false; why: string }>((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, why: `no answer within ${ms}ms` }), ms);
    p.then(
      (value) => {
        clearTimeout(timer);
        resolve({ ok: true, value });
      },
      (e) => {
        clearTimeout(timer);
        resolve({ ok: false, why: e instanceof Error ? e.message : String(e) });
      },
    );
  });

/** Runs every source at once under one cap. Never throws, never outlasts `capMs`. */
export async function captureFreezeEvidence(
  sources: EvidenceSources,
  capMs = EVIDENCE_CAP_MS,
): Promise<Record<string, unknown>> {
  try {
    const names = Object.keys(sources);
    const results = await Promise.all(
      names.map((n) => {
        let p: Promise<unknown>;
        try {
          p = Promise.resolve(sources[n]());
        } catch (e) {
          p = Promise.reject(e);
        }
        return settleWithin(p, capMs);
      }),
    );
    const out: Record<string, unknown> = { capturedAt: new Date().toISOString() };
    names.forEach((n, i) => {
      const r = results[i];
      out[n] = r.ok ? r.value : { unavailable: r.why };
    });
    return out;
  } catch (e) {
    return { unavailable: e instanceof Error ? e.message : String(e) };
  }
}

/** The runner's own load and memory, from Node: no browser involved. */
export async function runnerLoad(): Promise<unknown> {
  return {
    loadavg: os.loadavg(),
    cpus: os.cpus().length,
    freememMB: Math.round(os.freemem() / 1048576),
    totalmemMB: Math.round(os.totalmem() / 1048576),
    uptimeS: Math.round(os.uptime()),
  };
}

/** The heaviest processes on the runner right now (Linux/macOS `ps`). */
export function topProcesses(): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile(
      "ps",
      ["-eo", "pid,pcpu,pmem,rss,etime,comm", "--sort=-pcpu"],
      { timeout: 3_000 },
      (err, stdout) => (err ? reject(err) : resolve(stdout.split("\n").slice(0, 16))),
    );
  });
}
