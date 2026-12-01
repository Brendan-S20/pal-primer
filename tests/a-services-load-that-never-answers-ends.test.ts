// Settings > Services sat on "Loading services…" for good when listServices
// never answered (card PVTI_lAHOBlQ4TM4BrBbpzhM5TPU; Rigel held the request
// open on b4959c2a and the page was still loading at 330 s). A failed load
// already drew the error with Try again (#945); a load that never settles
// never got there. These pin the deadline and its wiring.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  SETTINGS_LOAD_TIMEOUT_MS,
  SettingsLoadTimeout,
  retryUnlessTimedOut,
  withLoadDeadline,
} from "@/lib/settings-load-deadline";

const root = join(import.meta.dirname, "..");
const page = readFileSync(join(root, "src/routes/_authenticated/settings.services.tsx"), "utf8");

describe("a settings load that never answers still ends", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("a request that never settles rejects with SettingsLoadTimeout at the deadline", async () => {
    const never = new Promise<never>(() => {});
    const out = withLoadDeadline(never, "services");
    const seen = out.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(SETTINGS_LOAD_TIMEOUT_MS - 1);
    let settled = false;
    void out.catch(() => {}).finally(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const e = await seen;
    expect(e).toBeInstanceOf(SettingsLoadTimeout);
    expect((e as Error).message).toBe("Loading your services took too long.");
  });

  it("an answer before the deadline is passed through and leaves no timer", async () => {
    const out = withLoadDeadline(Promise.resolve({ services: [] }), "services");
    await expect(out).resolves.toEqual({ services: [] });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a real failure is passed through unchanged, so the normal retries still apply", async () => {
    const boom = new Error("503");
    await expect(withLoadDeadline(Promise.reject(boom), "services")).rejects.toBe(boom);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is generous: well beyond a Slow 3G answer (about 4 s)", () => {
    expect(SETTINGS_LOAD_TIMEOUT_MS).toBeGreaterThanOrEqual(15_000);
  });
});

describe("retries", () => {
  it("a timed-out load is not retried in silence; Try again is the way back", () => {
    expect(retryUnlessTimedOut(0, new SettingsLoadTimeout("services"))).toBe(false);
  });

  it("any other failure keeps the app's three retries", () => {
    const e = new Error("network");
    expect(retryUnlessTimedOut(0, e)).toBe(true);
    expect(retryUnlessTimedOut(2, e)).toBe(true);
    expect(retryUnlessTimedOut(3, e)).toBe(false);
  });
});

describe("every reader of the services cache uses the deadline", () => {
  const picker = readFileSync(join(root, "src/components/client-detail/ServicePicker.tsx"), "utf8");

  it("Settings > Services loads through the shared definition", () => {
    expect(page).toMatch(
      /useQuery\(\s*orgServicesQueryOptions\(\(\) => list\(\{ data: \{ includeInactive: true \} \}\)\),?\s*\)/,
    );
  });

  it("the service pickers load through it too (#1117: New client started the request)", () => {
    expect(picker).toMatch(/queryFn: \(\) => withLoadDeadline\(load\(\), "services"\)/);
    expect(picker).toMatch(/retry: retryUnlessTimedOut/);
    expect(picker).toMatch(
      /useQuery\(\{\s*\.\.\.orgServicesQueryOptions\(\(\) => list\(\{ data: \{ includeInactive: true \} \}\)\),\s*enabled,/,
    );
  });

  it('no other file defines its own load for ["services", "all"]', () => {
    const offenders = walk(join(root, "src"))
      .filter((f) => /\.(ts|tsx)$/.test(f))
      .filter((f) => !f.endsWith("client-detail/ServicePicker.tsx"))
      .filter((f) => {
        const text = readFileSync(f, "utf8");
        return /queryKey:\s*(SERVICES_QUERY_KEY|\[\s*"services",\s*"all"\s*\])/.test(text);
      });
    expect(offenders).toEqual([]);
  });

  it("still draws the error with Try again when the list has not arrived", () => {
    expect(page).toMatch(/data === undefined \?/);
    expect(page).toMatch(/<SettingsLoadError\s+what="services"/);
  });
});

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}
