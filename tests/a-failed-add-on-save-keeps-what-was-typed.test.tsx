// @vitest-environment happy-dom
//
// The #1344 pattern in the office: Settings → Services → "New add-on" cleared
// its fields on the click, before the server answered. A save that failed
// (a duplicate code, a dropped connection) left an empty form and a toast,
// and the owner typed the add-on again. It now clears once the add-on is
// saved, and only then.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  upsert: vi.fn(),
  error: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: h.error, warning: vi.fn() }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/addons.functions", () => ({
  listAddonServices: vi.fn(async () => ({ services: [] })),
  upsertAddonService: h.upsert,
}));
vi.mock("@/components/CommercialOnly", () => ({
  useServiceLines: () => ({ lines: ["pet_waste"] }),
}));

import { AddonsCatalog } from "@/components/settings/AddonsCatalog";

let root: Root | null = null;
let host: HTMLElement;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  h.upsert.mockReset();
  h.error.mockReset();
});

async function draw() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client: qc }, createElement(AddonsCatalog)));
  });
}

/** The "New add-on" form's text inputs, in order: code, name, price, … */
function fields() {
  const form = host.querySelector("form")!;
  return { form, inputs: Array.from(form.querySelectorAll<HTMLInputElement>("input")) };
}

function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function fillAndSubmit() {
  const { form, inputs } = fields();
  type(inputs[0], "XTRA");
  type(inputs[1], "Extra visit");
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  // Let the rejected or resolved save settle.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe("New add-on", () => {
  it("keeps the code and name when the save fails", async () => {
    h.upsert.mockRejectedValue(new Error("duplicate key"));
    await draw();
    await fillAndSubmit();
    expect(h.upsert).toHaveBeenCalledTimes(1);
    expect(h.error).toHaveBeenCalled();
    const { inputs } = fields();
    expect(inputs[0].value).toBe("XTRA");
    expect(inputs[1].value).toBe("Extra visit");
  });

  it("clears once the add-on is saved", async () => {
    h.upsert.mockResolvedValue({ ok: true });
    await draw();
    await fillAndSubmit();
    expect(h.upsert).toHaveBeenCalledTimes(1);
    const { inputs } = fields();
    expect(inputs[0].value).toBe("");
    expect(inputs[1].value).toBe("");
  });
});
