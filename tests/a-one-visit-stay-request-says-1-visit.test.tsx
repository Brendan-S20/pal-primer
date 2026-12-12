// @vitest-environment jsdom
// The portal's stay request counts the visits it will ask for. A one-day
// drop-in with one window read "1 visits requested."
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start", async (importActual) => ({
  ...(await importActual<typeof import("@tanstack/react-start")>()),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@/lib/portal-ui", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/portal-ui")>()),
  usePortalCtx: () => ({ token: "t", verified: true, invalidatePortal: vi.fn() }),
  usePortalTimezone: () => "America/Detroit",
}));
vi.mock("@tanstack/react-query", async (importActual) => ({
  ...(await importActual<typeof import("@tanstack/react-query")>()),
  useQuery: () => ({
    data: {
      offered: true,
      canRequest: true,
      services: [{ id: "s", name: "Drop-in visit", price_unit: "per_visit" }],
      properties: [{ id: "h", street: "1 Main St" }],
      pets: [],
    },
    isError: false,
  }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
// The real pickers are popovers; a plain input is enough to set the dates.
vi.mock("@/components/fields", () => ({
  DateField: ({ label, onChange }: { label: string; onChange: (v: string) => void }) =>
    createElement("button", {
      type: "button",
      "data-label": label,
      onClick: (e: { currentTarget: HTMLButtonElement }) => onChange(e.currentTarget.value),
    }),
  TimeField: () => null,
}));

import { PortalStayRequest } from "@/components/portal/Stays";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let done: (() => void) | undefined;
afterEach(() => done?.());

async function countLine(firstDay: string, lastDay: string) {
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  done = () => {
    act(() => root.unmount());
    el.remove();
  };
  await act(async () => root.render(createElement(PortalStayRequest)));
  for (const [label, day] of [
    ["First day", firstDay],
    ["Last day", lastDay],
  ]) {
    const field = el.querySelector<HTMLButtonElement>(`[data-label="${label}"]`)!;
    field.value = day;
    await act(async () => field.click());
  }
  return [...el.querySelectorAll("p")]
    .map((p) => p.textContent)
    .find((t) => t?.includes("requested."));
}

describe("the portal's stay visit count", () => {
  it("says 1 visit for a one-day, one-window drop-in", async () => {
    expect(await countLine("2027-03-01", "2027-03-01")).toBe("1 visit requested.");
  });

  it("keeps the plural for more than one", async () => {
    expect(await countLine("2027-03-01", "2027-03-02")).toBe("2 visits requested.");
  });
});
