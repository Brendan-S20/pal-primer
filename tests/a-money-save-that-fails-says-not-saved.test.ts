import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

/**
 * #1331. A failed save on Leads, Quotes, Invoices, Clients and Payments
 * toasted `e.message` as it came back, so a validator's issue list or a
 * database sentence reached the office on a money action. Same fix as the
 * Schedule (#1324): every error toast goes through readableError.
 */

const FILES = [
  "src/routes/_authenticated/leads.tsx",
  "src/routes/_authenticated/invoices.index.tsx",
  "src/routes/_authenticated/invoices.$invoiceId.tsx",
  "src/routes/_authenticated/clients.index.tsx",
  "src/routes/_authenticated/payments.tsx",
  "src/routes/_authenticated/quotes.$quoteId.tsx",
  "src/components/InvoiceDrawer.tsx",
  "src/components/StaffInvoicePayForm.tsx",
  "src/components/quotes/QuoteEditor.tsx",
  "src/components/InvoiceThisVisit.tsx",
  "src/components/PaymentRouting.tsx",
  "src/lib/stale-write-toast.ts",
];

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const RAW_TOAST =
  /toast\.error\(\s*(?:\(\s*\w+ as Error\s*\)|\w+\??)\.message\b|toast\.error\(\s*\w+ instanceof Error (?:&& \w+\.message )?\? \w+\.message/;

describe("a money-page save that fails says it was not saved", () => {
  it.each(FILES)("%s never toasts a raw error message", (file) => {
    const offenders = read(file)
      .split("\n")
      .map((line, i) => ({ line: line.trim(), at: i + 1 }))
      .filter(({ line }) => RAW_TOAST.test(line))
      // Left on purpose: a failed load, not a save. It needs wording from Brendan.
      .filter(({ line }) => !line.includes("needs-wording"));
    expect(offenders).toEqual([]);
  });

  it("toastSaveError shows the fallback for a validator's issue list, and a refusal as written", async () => {
    const error = vi.fn();
    vi.doMock("sonner", () => ({ toast: { error } }));
    const { toastSaveError } = await import("@/lib/stale-write-toast");
    toastSaveError(new Error(JSON.stringify([{ code: "invalid_type", path: ["id"], message: "Required" }])), () => {});
    toastSaveError(new Error("Customer already paid."), () => {});
    expect(error.mock.calls.map((c) => c[0])).toEqual(["Could not save", "Customer already paid."]);
  });
});
