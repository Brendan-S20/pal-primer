// #1354: a blackout date that fails to save or remove says so, in fixed
// words. The server's own text (a constraint name, say) never reaches the page.
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  options: [] as Array<{ mutationFn: unknown; onError?: (e: unknown) => void }>,
  toastError: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opts: unknown) => ({ options: opts }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useQuery: () => ({ data: { blackouts: [] }, isLoading: false, isError: false }),
  useMutation: (o: { mutationFn: unknown; onError?: (e: unknown) => void }) => {
    h.options.push(o);
    return { mutate: vi.fn(), isPending: false, error: new Error("raw server text") };
  },
}));
vi.mock("sonner", () => ({ toast: { error: h.toastError } }));
vi.mock("@/lib/blackouts.functions", () => ({
  listBlackouts: vi.fn(),
  addBlackout: vi.fn(),
  deleteBlackout: vi.fn(),
}));
vi.mock("@/components/HelpTip", () => ({ HelpTip: () => null }));
vi.mock("@/components/settings/SettingsLoadGate", () => ({
  SettingsLoadGate: () => null,
}));

const RAW = 'duplicate key value violates unique constraint "blackouts_org_day_key"';

async function render() {
  const { Route } = await import("@/routes/_authenticated/settings.blackouts");
  const Page = (Route as unknown as { options: { component: () => unknown } }).options.component;
  return renderToStaticMarkup(createElement(Page as never));
}

describe("blackout dates failures", () => {
  beforeEach(() => {
    h.options.length = 0;
    h.toastError.mockClear();
  });

  it("says the exact save failure and nothing the server said", async () => {
    await render();
    const [add] = h.options;
    add.onError?.(new Error(RAW));
    expect(h.toastError).toHaveBeenCalledTimes(1);
    expect(h.toastError).toHaveBeenCalledWith("That blackout date could not be saved. Try again.");
    expect(JSON.stringify(h.toastError.mock.calls)).not.toContain("blackouts_org_day_key");
  });

  it("says the exact remove failure and nothing the server said", async () => {
    await render();
    const del = h.options[1];
    del.onError?.(new Error(RAW));
    expect(h.toastError).toHaveBeenCalledWith(
      "That blackout date could not be removed. Try again.",
    );
    expect(JSON.stringify(h.toastError.mock.calls)).not.toContain("blackouts_org_day_key");
  });

  it("does not print the mutation's error text on the page", async () => {
    const html = await render();
    expect(html).not.toContain("raw server text");
    const src = readFileSync(
      new URL("../src/routes/_authenticated/settings.blackouts.tsx", import.meta.url),
      "utf8",
    );
    expect(src).not.toMatch(/Mut\.error/);
  });

  it("clears the form only on success, so a failed save keeps what was typed", () => {
    const src = readFileSync(
      new URL("../src/routes/_authenticated/settings.blackouts.tsx", import.meta.url),
      "utf8",
    );
    const onError = src.slice(src.indexOf("onError: () => toast.error(BLACKOUT_SAVE_FAILED)"));
    expect(onError.split("\n")[0]).not.toMatch(/setBlackoutOn|setReason/);
    expect(src.match(/setBlackoutOn\(""\)/g)).toHaveLength(1);
    expect(src.indexOf('setBlackoutOn("")')).toBeLessThan(src.indexOf("onError"));
  });
});
