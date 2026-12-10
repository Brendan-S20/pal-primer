// @vitest-environment happy-dom
//
// #1152, the first-hour polish, the two items still open on Dec 9 2026:
//
//   1. Setup step 3's guide said "Email them a welcome" was on the new-client
//      form's last step. It is only there when the client has an email
//      address (clients.new.tsx draws WelcomeEmailOptIn behind primaryEmail),
//      so an owner adding a client with no email never saw it. The guide now
//      says when the box shows, and still that nothing is sent unless ticked.
//   2. Setup step 2's "First cleanup" was Required with nothing picked. It now
//      starts on the business's own mode: Off for a new business, the same as
//      a first visit booked from the new-client wizard. The owner can change it.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const { setupFirstCleanupStart } = await import("@/lib/setup-pricing");
const { FIRST_CLEANUP_OFF } = await import("@/lib/first-cleanup");
const { SetupFirstCleanupChoice } = await import("@/components/SetupFirstCleanupChoice");
const { serviceAreaStepProblem } = await import("@/lib/setup-area-problem");

// ── 1. The guide describes the form as it is ────────────────────────────────

describe("setup step 3's guide only promises what the new-client form does", () => {
  const SETUP = read("src/routes/_authenticated/setup.tsx");
  const NEW_CLIENT = read("src/routes/_authenticated/clients.new.tsx");
  const panel = SETUP.slice(
    SETUP.indexOf("function ClientsPanel"),
    SETUP.indexOf("// ── 4. Who runs the route"),
  );
  const copy = panel.replace(/\s+/g, " ");

  it("ties the welcome box to the client having an email, as the form does", () => {
    // The form draws the box only on its last step and only with an email.
    expect(NEW_CLIENT).toMatch(
      /step === steps\.length - 1 && \(primaryEmail \?\? ""\)\.trim\(\) && \(\s*<WelcomeEmailOptIn/,
    );
    expect(copy).toContain(
      `When they have an email address, the form's last step shows "Email them a welcome"`,
    );
    // No longer told as if it were always there.
    expect(copy).not.toContain(`unless you tick "Email them a welcome" on the form's last step`);
  });

  it("still says nothing is sent by saving, in the box's own words", () => {
    expect(copy).toContain("Saving the client emails them nothing.");
    expect(copy).toContain("nothing is sent unless you tick it");
    const BOX = read("src/components/client-detail/WelcomeEmailOptIn.tsx");
    expect(BOX).toContain("Nothing is sent unless you tick this");
    expect(BOX).toContain("You can send it later from the client's page.");
    expect(copy).toContain("You can send it later from the client's page.");
  });
});

// ── 2. First cleanup starts on an answer ────────────────────────────────────

describe("setup step 2's first cleanup starts on the business's own mode", () => {
  it("is Off for a new business, Flat for one already charging flat", () => {
    expect(setupFirstCleanupStart(FIRST_CLEANUP_OFF)).toBe("off");
    expect(setupFirstCleanupStart({ ...FIRST_CLEANUP_OFF, mode: "flat" })).toBe("flat");
  });

  it("is not asked while loading, or for a business tiered on Zones", () => {
    expect(setupFirstCleanupStart(undefined)).toBeNull();
    expect(setupFirstCleanupStart(null)).toBeNull();
    expect(
      setupFirstCleanupStart({
        mode: "by_last_cleaned",
        tiers: [{ id: "month", label: "Within a month", priceCents: 5000 }],
        perExtraDogCents: 0,
      }),
    ).toBeNull();
  });

  it("lets a fresh step 2 save without a first-cleanup pick", () => {
    const fresh = {
      price: "20",
      zip: "48226",
      pin: null,
      tiered: false,
      firstCleanup: setupFirstCleanupStart(FIRST_CLEANUP_OFF),
      firstCleanupPrice: "",
      schedulesOk: true,
    };
    expect(serviceAreaStepProblem(fresh)).toBeNull();
  });

  it("is wired as the step's starting value", () => {
    const SETUP = read("src/routes/_authenticated/setup.tsx");
    expect(SETUP).toContain("firstCleanup ?? setupFirstCleanupStart(fcPricing)");
  });

  let host: HTMLElement;
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
  });

  it("draws Off pressed, no nudge, and Flat still one click away", async () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const onChange = vi.fn();
    await act(async () =>
      root!.render(
        <SetupFirstCleanupChoice
          tiered={false}
          value={setupFirstCleanupStart(FIRST_CLEANUP_OFF)}
          onChange={onChange}
          price=""
          onPriceChange={() => {}}
        />,
      ),
    );
    expect(host.querySelector("#setup-first-cleanup-off")!.getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(host.querySelector("#setup-first-cleanup-flat")!.getAttribute("aria-pressed")).toBe(
      "false",
    );
    expect(host.querySelector("[data-setup-first-cleanup-unchosen]")).toBeNull();
    await act(async () => (host.querySelector("#setup-first-cleanup-flat") as HTMLElement).click());
    expect(onChange).toHaveBeenCalledWith("flat");
  });
});
