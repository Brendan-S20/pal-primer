// @vitest-environment happy-dom
//
// #1467. The Active switch on Platform → Coupons had no error handler. A
// save that failed left the switch where it was and said nothing. It now says
// "That didn't save. Try again in a minute.", as creating a coupon on the same page already does.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  toggle: vi.fn(),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));

vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (options: unknown) => ({ options }),
}));
vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: (f: unknown) => f,
}));
vi.mock("@/lib/platform-billing.functions", () => ({
  listPlatformCoupons: vi.fn(async () => ({
    rows: [
      {
        id: "c-1",
        code: "SPRING",
        percent_off: 20,
        amount_off_cents: null,
        duration: "once",
        duration_in_months: null,
        times_redeemed: 0,
        max_redemptions: null,
        expires_at: null,
        stripe_coupon_id: null,
        is_active: true,
      },
    ],
  })),
  createPlatformCoupon: vi.fn(),
  setPlatformCouponActive: h.toggle,
}));

import { Route } from "@/routes/platform.coupons";

let root: Root | null = null;
let host: HTMLElement;

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
});

async function flush() {
  for (let i = 0; i < 5; i++) await act(async () => await new Promise((r) => setTimeout(r, 0)));
}

async function mount() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const Page = (Route as unknown as { options: { component: () => JSX.Element } }).options
    .component;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(Page))));
  await flush();
}

function flip() {
  const sw = host.querySelector('[role="switch"]');
  expect(sw).not.toBeNull();
  act(() => sw!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

describe("the coupon Active switch", () => {
  it("says it did not save when turning a coupon off failed", async () => {
    h.toggle.mockRejectedValue(new Error(""));
    await mount();
    flip();
    await flush();
    expect(h.toggle).toHaveBeenCalledWith({ data: { id: "c-1", is_active: false } });
    expect(h.toast.error).toHaveBeenCalledWith("That didn't save. Try again in a minute.");
  });

  it("says nothing when it saved", async () => {
    h.toggle.mockResolvedValue({ ok: true });
    await mount();
    flip();
    await flush();
    expect(h.toggle).toHaveBeenCalled();
    expect(h.toast.error).not.toHaveBeenCalled();
  });
});
