// #1460. analyzeDayWeather writes weather_flagged / weather_note on the day's
// visits, then returns how many it flagged. Neither write's error was looked
// at, so a failed save still came back as "N visits flagged for weather" (or
// "No weather risk detected" after old flags failed to clear). It now throws,
// with no message of its own, so the strip shows its existing "Couldn't
// check the weather." and no count.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readableError } from "@/lib/readable-error";

const context: { supabase: unknown; userId: string } = { supabase: null, userId: "office-user" };
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate: (data: unknown) => unknown = (data) => data;
    const builder = {
      middleware: () => builder,
      inputValidator: (fn: (data: unknown) => unknown) => {
        validate = fn;
        return builder;
      },
      handler:
        (fn: (args: { data: unknown; context: unknown }) => unknown) =>
        async (args: { data: unknown }) =>
          fn({ data: validate(args.data), context }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/authz.server", () => ({
  resolveCaller: async () => ({ orgId: "org-1" }),
}));
const forecast = vi.hoisted(() => ({ risky: true }));
vi.mock("@/lib/weather.functions", () => ({
  cachedForecast: async () => ({
    forecast: [
      {
        date: "2026-12-11",
        risky: forecast.risky,
        reasons: forecast.risky ? ["heavy rain"] : [],
        precip_prob: 90,
        wind_max: 10,
        temp_max: 40,
      },
    ],
  }),
}));

import { analyzeDayWeather } from "@/lib/weather-day.functions";

type Write = { table: string; patch: unknown };
let writes: Write[];
let writeError: { message: string } | null;

/** A PostgREST-shaped fake: reads answer from `reads`, updates are recorded
 *  and answer with `writeError`. */
function fakeSupabase() {
  const reads: Record<string, unknown[]> = {
    zones: [{ id: "z-1", name: "North", latitude: 42.3, longitude: -83 }],
    subscriptions: [{ id: "sub-1", zone_id: "z-1" }],
    visits: [{ id: "v-1", subscription_id: "sub-1", status: "scheduled" }],
  };
  return {
    from(table: string) {
      let patch: unknown = undefined;
      const q: Record<string, (...args: never[]) => unknown> = {
        select: () => q,
        eq: () => q,
        in: () => q,
        update: (p: unknown) => {
          patch = p;
          return q;
        },
        then: (resolve: (v: unknown) => void, reject: (e: unknown) => void) => {
          if (patch !== undefined) {
            writes.push({ table, patch });
            return Promise.resolve({ data: null, error: writeError }).then(resolve, reject);
          }
          return Promise.resolve({ data: reads[table] ?? [], error: null }).then(resolve, reject);
        },
      };
      return q;
    },
  };
}

beforeEach(() => {
  writes = [];
  writeError = null;
  forecast.risky = true;
  context.supabase = fakeSupabase();
});

describe("analyzeDayWeather when saving the flags fails", () => {
  it("returns the count once the flag is saved", async () => {
    const r = await analyzeDayWeather({ data: { day: "2026-12-11" } });
    expect(r.flagged_count).toBe(1);
    expect(writes).toEqual([
      { table: "visits", patch: { weather_flagged: true, weather_note: "heavy rain" } },
    ]);
  });

  it("throws instead of reporting a flag that was not saved", async () => {
    writeError = { message: "permission denied for table visits" };
    await expect(analyzeDayWeather({ data: { day: "2026-12-11" } })).rejects.toThrow();
  });

  it("throws instead of reporting no risk when clearing old flags failed", async () => {
    forecast.risky = false;
    writeError = { message: "permission denied for table visits" };
    await expect(analyzeDayWeather({ data: { day: "2026-12-11" } })).rejects.toThrow();
  });

  it("the strip then shows its own sentence, not the database's", async () => {
    writeError = { message: "permission denied for table visits" };
    const e = await analyzeDayWeather({ data: { day: "2026-12-11" } }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(Error);
    expect(readableError(e, "Couldn't check the weather.")).toBe("Couldn't check the weather.");
  });
});
