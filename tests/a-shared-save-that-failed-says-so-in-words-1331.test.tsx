// @vitest-environment happy-dom
//
// A save in a shared component that failed showed the server's raw message
// (#1331). A validator's rejection is a JSON issue list, so an owner got
// brackets and field paths in a toast, and a dropped connection said
// "Failed to fetch". Saves now go through readableError with the existing
// "That didn't save. Try again in a minute." (or the call's own fallback), which keeps
// the product's own refusals as they are.
//
// The first block clicks a real save (Franchise → New code). The second keeps
// the rest of the sweep from drifting back: in each file it names, only the
// calls that are not saves (AI drafts, sends, impersonation, Stripe's own
// error) may still show a raw message.
//
// Against main d1751cbd both blocks fail.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const createCode = vi.fn();
const toastError = vi.fn();

vi.mock("@tanstack/react-start", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useServerFn: (f: unknown) => f,
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    info: vi.fn(),
    error: (...a: unknown[]) => toastError(...a),
  }),
}));
vi.mock("@/lib/franchise.functions", () => ({
  createFranchiseLinkCode: (...a: unknown[]) => createCode(...a),
  listFranchiseLinkCodes: vi.fn(async () => ({ codes: [] })),
  revokeFranchiseLinkCode: vi.fn(),
}));

import "@/lib/i18n";
import { COULDNT_REACH } from "@/lib/readable-error";
const { FranchiseLinkCodes } = await import("@/components/FranchiseLinkCodes");

const ISSUES = JSON.stringify([{ code: "invalid_type", path: ["data"], message: "Required" }]);

let root: Root | null = null;
let host: HTMLElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  createCode.mockReset();
  toastError.mockReset();
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
});

async function settle() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function clickNewCode() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(host);
  await act(async () => {
    root!.render(
      createElement(QueryClientProvider, { client: qc }, createElement(FranchiseLinkCodes)),
    );
  });
  await settle();
  const button = [...host.querySelectorAll("button")].find((b) => b.textContent === "New code");
  expect(button).toBeTruthy();
  await act(async () => button!.click());
  await settle();
}

describe("a shared save that failed", () => {
  it("says it did not save, not the validator's issue list", async () => {
    createCode.mockRejectedValue(new Error(ISSUES));
    await clickNewCode();
    expect(toastError).toHaveBeenCalledWith("That didn't save. Try again in a minute.");
    expect(JSON.stringify(toastError.mock.calls)).not.toContain("invalid_type");
  });

  it("says the connection dropped, not Failed to fetch", async () => {
    createCode.mockRejectedValue(new TypeError("Failed to fetch"));
    await clickNewCode();
    expect(toastError).toHaveBeenCalledWith(COULDNT_REACH);
  });

  it("keeps the product's own refusal as it is", async () => {
    createCode.mockRejectedValue(new Error("Only the parent business can issue codes."));
    await clickNewCode();
    expect(toastError).toHaveBeenCalledWith("Only the parent business can issue codes.");
  });
});

/** Raw messages still allowed per file: calls that are not saves. */
const STILL_RAW: Record<string, number> = {
  "src/components/CalendarFeedCard.tsx": 0,
  "src/components/FieldCollectionsCard.tsx": 0,
  "src/components/FranchiseLinkCodes.tsx": 0,
  "src/components/PushToggle.tsx": 0,
  "src/components/VaccineReviewQueue.tsx": 0,
  "src/components/VisitChecklistEditor.tsx": 0,
  "src/components/client-detail/PetVaccines.tsx": 0,
  "src/components/directory/DirectoryPhotosSettings.tsx": 0,
  // Content, review reply, churn scoring, digest and price suggestions: AI runs.
  "src/components/ai/AiPanels.tsx": 0,
  "src/routes/platform.addons.tsx": 0,
  // The announcement email send says one sentence now (#1481).
  "src/routes/platform.announcements.tsx": 0,
  "src/routes/platform.coupons.tsx": 0,
  "src/routes/platform.invites.tsx": 0,
  // Creating Stripe prices: Stripe's own error still reaches the screen, now
  // through readableError so a dropped connection reads as words (#1480).
  "src/routes/platform.plans.tsx": 0,
  "src/routes/platform.referrals.tsx": 0,
  "src/routes/platform.tenants.$id.tsx": 0,
  "src/routes/platform.tenants.index.tsx": 0,
  // The password-reset sends say one sentence now (#1479).
  "src/routes/platform.users.tsx": 0,
};

const RAW =
  /toast\.error\(\s*(?:e|err|\(e as Error\)|\(err as Error\))\??\.message(?:\s*\?\?[^)]*)?\s*[,)]/g;

describe("the rest of the sweep", () => {
  for (const [file, allowed] of Object.entries(STILL_RAW)) {
    it(`${file} shows a raw message only where it is not a save`, () => {
      const src = readFileSync(resolve(__dirname, "..", file), "utf8");
      expect((src.match(RAW) ?? []).length).toBe(allowed);
    });
  }
});
