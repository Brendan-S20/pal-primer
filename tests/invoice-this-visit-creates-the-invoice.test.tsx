// @vitest-environment happy-dom
//
// #1135: on a completed visit, "Invoice this visit · $25.00" closed with no
// toast, no error and no invoice, and no invoice request went out.
//
// The question ("Invoice this visit for $25.00?") was drawn only while the
// visit read "ready". Anything that changed that read while it was open
// took it away: its promise never settled, so no request was sent and
// nothing was said. And a refusal that came back with no message was a
// toast with no words. These drive the real popup (EditDrawer, as on the
// client's Visits tab) through CompletedVisitActions.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WRITE_NOT_SAVED } from "@/lib/error-tag";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const READY = {
  state: "ready",
  totalCents: 2500,
  lines: [{ description: "QA Weekly Scoop", amountCents: 2500 }],
};

const h = vi.hoisted(() => ({
  getVisitInvoicing: vi.fn(),
  invoiceVisit: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ Link: () => null }));
vi.mock("@/hooks/useMyRole", () => ({
  usePermissions: () => ({ can: () => true, role: "owner", loading: false }),
}));
vi.mock("@/lib/invoices.functions", () => ({
  getVisitInvoicing: h.getVisitInvoicing,
  invoiceVisit: h.invoiceVisit,
}));
vi.mock("@/lib/visits.functions", () => ({
  reopenVisitFromOffice: vi.fn(),
  markVisitMissedFromOffice: vi.fn(),
}));
vi.mock("@/lib/notifications.functions", () => ({
  sendInvoiceEmail: vi.fn(),
  getEmailSendStatus: vi.fn(),
}));

const { CompletedVisitActions } = await import("@/components/CompletedVisitActions");
const { EditDrawer } = await import("@/components/client-detail/EditDrawer");

const VISIT_ID = "11111111-1111-4111-8111-111111111111";
let root: Root | null = null;
let qc: QueryClient;

beforeEach(() => {
  h.getVisitInvoicing.mockReset().mockResolvedValue(READY);
  h.invoiceVisit.mockReset().mockResolvedValue({ invoiceId: "inv-1", totalCents: 2500 });
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 10));
  });
const button = (label: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(label));
const alertText = () =>
  [...document.querySelectorAll('[role="alert"]')].map((n) => n.textContent ?? "").join(" ");

async function openTheVisit() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(
          EditDrawer,
          { open: true, onClose: () => {}, title: "Visit on Wed, Dec 2" },
          createElement(CompletedVisitActions, {
            visit: { id: VISIT_ID, status: "completed" },
          }),
        ),
      ),
    ),
  );
  await flush();
}

async function click(label: string) {
  const b = button(label);
  expect(b, `a "${label}" button`).toBeTruthy();
  await act(async () => {
    b!.click();
  });
  await flush();
}

describe("Invoice this visit (#1135)", () => {
  it("asks, then sends the invoice request", async () => {
    await openTheVisit();
    await click("Invoice this visit · $25.00");
    await click("Create invoice");
    expect(h.invoiceVisit).toHaveBeenCalledWith({ data: { visitId: VISIT_ID } });
  });

  it("keeps the question open when the visit's invoicing is read again, and the click still reaches the server", async () => {
    await openTheVisit();
    await click("Invoice this visit · $25.00");
    expect(button("Create invoice")).toBeTruthy();

    // While the question is open the visit is read again and no longer
    // reads ready (here: something else is now billing it).
    h.getVisitInvoicing.mockResolvedValue({
      state: "blocked",
      reason: "This visit is being invoiced.",
    });
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ["visit-invoicing", VISIT_ID] });
    });
    await flush();

    // Main lost the question here: no button to press, no request, no words.
    h.invoiceVisit.mockRejectedValue(new Error("This visit is being invoiced."));
    await click("Create invoice");
    expect(h.invoiceVisit).toHaveBeenCalledTimes(1);
    expect(alertText()).toContain("This visit is being invoiced.");
  });

  it("says something on screen when the server refuses without a message", async () => {
    h.invoiceVisit.mockRejectedValue(new Error(""));
    await openTheVisit();
    await click("Invoice this visit · $25.00");
    await click("Create invoice");
    expect(h.invoiceVisit).toHaveBeenCalledTimes(1);
    expect(alertText()).toContain("The invoice was not created.");
  });

  it("says it didn't save, not the error code, when the server refuses the read", async () => {
    h.invoiceVisit.mockRejectedValue(new Error(WRITE_NOT_SAVED));
    await openTheVisit();
    await click("Invoice this visit · $25.00");
    await click("Create invoice");
    expect(alertText()).toBe("That didn't save. Try again in a minute.");
  });
});
