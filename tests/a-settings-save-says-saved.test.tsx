// @vitest-environment happy-dom
// #1122: Scheduling saves as you go and says so; Invoicing saved on a button
// and said nothing once it had. A page with a Save button now reads
// "Unsaved changes" while edits wait and "Saved" once they are stored.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, Suspense, type ComponentType, type ReactNode } from "react";

vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: (f: unknown) => f,
}));

// What the server holds: a save changes what the next read returns.
const db = vi.hoisted(() => ({
  org: { auto_invoice_enabled: true, invoice_net_days: 15, invoice_grace_days: 3 },
  tax: { rateBps: 0, label: "Sales tax" },
  emails: { notify_email_quote_sent: true, quote_followup_days: 0 } as Record<string, unknown>,
  failNext: false,
}));
vi.mock("@/lib/automation.functions", () => ({
  getAutomationSettings: async () => ({ ...db.org }),
  updateAutomationSettings: async ({ data }: { data: Record<string, unknown> }) => {
    if (db.failNext) {
      db.failNext = false;
      throw new Error("Could not save");
    }
    db.org = {
      auto_invoice_enabled: data.autoInvoiceEnabled as boolean,
      invoice_net_days: data.invoiceNetDays as number,
      invoice_grace_days: data.invoiceGraceDays as number,
    };
    return {};
  },
}));
vi.mock("@/lib/sales-tax.functions", () => ({
  getSalesTaxSettings: async () => ({ ...db.tax }),
  updateSalesTaxSettings: async ({ data }: { data: { rateBps: number; label: string } }) => {
    db.tax = { ...data };
    return {};
  },
}));
vi.mock("@/lib/email-settings.functions", () => ({
  getEmailSettings: async () => ({ ...db.emails }),
  updateEmailSettings: async ({ data }: { data: Record<string, unknown> }) => {
    db.emails = { ...db.emails, ...data };
    return {};
  },
}));
vi.mock("@/hooks/useMyRole", () => ({ usePermissions: () => ({ can: () => false }) }));
vi.mock("@/components/CommercialOnly", () => ({ useServiceLines: () => ({ lines: [] }) }));
vi.mock("@/components/settings/WeeklyDigestCard", () => ({ WeeklyDigestCard: () => null }));

import { saveStatusText } from "@/components/SaveStatus";
import { Route as Invoicing } from "@/routes/_authenticated/settings.invoicing";
import { Route as Emails } from "@/routes/_authenticated/settings.emails";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: { root: Root; el: HTMLElement }[] = [];
async function render(node: ReactNode) {
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  roots.push({ root, el });
  await act(async () => root.render(node));
}
afterEach(async () => {
  for (const { root, el } of roots.splice(0)) {
    await act(async () => root.unmount());
    el.remove();
  }
  document.body.innerHTML = "";
  db.org = { auto_invoice_enabled: true, invoice_net_days: 15, invoice_grace_days: 3 };
  db.tax = { rateBps: 0, label: "Sales tax" };
  db.emails = { notify_email_quote_sent: true, quote_followup_days: 0 };
  db.failNext = false;
});
const tick = () => act(() => new Promise<void>((r) => setTimeout(r, 10)));
async function until(check: () => unknown) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await tick();
  }
  throw new Error(`timed out; the page reads: ${document.body.textContent}`);
}
const reads = (text: string) => (document.body.textContent ?? "").includes(text);
/** The status line beside a given Save button. */
const statusBeside = (name: string) =>
  [...document.querySelectorAll("button")]
    .find((b) => b.textContent?.trim() === name)
    ?.parentElement?.querySelector('[role="status"]')?.textContent ?? "";
const click = async (name: string) => {
  const b = [...document.querySelectorAll("button")].find((x) => x.textContent?.trim() === name);
  if (!b) throw new Error(`no ${name} button`);
  await act(async () => b.click());
};
async function type(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!;
  await act(async () => {
    set.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
const byId = (id: string) => document.getElementById(id) as HTMLInputElement;

async function open(path: string, component: unknown, ready: () => unknown) {
  const root = createRootRoute({ component: () => <Outlet /> });
  const Page = component as ComponentType;
  const page = createRoute({
    getParentRoute: () => root,
    path,
    component: () => (
      <Suspense fallback={null}>
        <Page />
      </Suspense>
    ),
  });
  const other = createRoute({
    getParentRoute: () => root,
    path: "/dashboard",
    component: () => <p>The dashboard</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([page, other]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await until(ready);
  return router;
}

describe("the line beside a Save button", () => {
  it("reads unsaved over saved, and nothing before either", () => {
    expect(saveStatusText(false, false)).toBeNull();
    expect(saveStatusText(true, false)).toBe("Unsaved changes");
    expect(saveStatusText(false, true)).toBe("Saved");
    expect(saveStatusText(true, true)).toBe("Unsaved changes");
  });
});

describe("Settings, Invoicing", () => {
  const openInvoicing = () =>
    open("/settings/invoicing", Invoicing.options.component, () => byId("netdays"));

  it("says Saved after the net terms are saved, and leaves without asking", async () => {
    const router = await openInvoicing();
    const save = "Save invoicing settings";
    expect(statusBeside(save)).toBe("");
    await type(byId("netdays"), "30");
    expect(statusBeside(save)).toBe("Unsaved changes");
    await click(save);
    await until(() => statusBeside(save) === "Saved");
    expect(db.org.invoice_net_days).toBe(30);
    await act(async () => void router.navigate({ to: "/dashboard" } as never));
    await until(() => reads("The dashboard"));
    expect(reads("Leave without saving?")).toBe(false);
  });

  it("reads unsaved again when a field changes after saving", async () => {
    await openInvoicing();
    const save = "Save invoicing settings";
    await type(byId("netdays"), "30");
    await click(save);
    await until(() => statusBeside(save) === "Saved");
    await type(byId("netdays"), "45");
    expect(statusBeside(save)).toBe("Unsaved changes");
  });

  it("never says Saved when the save failed", async () => {
    await openInvoicing();
    const save = "Save invoicing settings";
    db.failNext = true;
    await type(byId("netdays"), "30");
    await click(save);
    await until(() => !reads("Saving…"));
    await tick();
    expect(statusBeside(save)).toBe("Unsaved changes");
  });

  it("says Saved for the sales tax on its own card", async () => {
    await openInvoicing();
    const save = "Save sales tax";
    // The sales tax card loads on its own, after the net terms may already be there.
    await until(() => byId("taxrate"));
    await type(byId("taxrate"), "6");
    expect(statusBeside(save)).toBe("Unsaved changes");
    await click(save);
    await until(() => statusBeside(save) === "Saved");
    expect(db.tax.rateBps).toBe(600);
    expect(statusBeside("Save invoicing settings")).toBe("");
  });
});

describe("Settings, Email notifications", () => {
  const openEmails = () =>
    open("/settings/emails", Emails.options.component, () => byId("quote-followup-days"));

  it("says unsaved, asks before leaving, and says Saved once saved", async () => {
    const router = await openEmails();
    const select = byId("quote-followup-days") as unknown as HTMLSelectElement;
    expect(statusBeside("Save")).toBe("");
    await type(select, "3");
    expect(statusBeside("Save")).toBe("Unsaved changes");
    await act(async () => void router.navigate({ to: "/dashboard" } as never));
    await until(() => reads("Leave without saving?"));
    await click("Stay on this page");
    await until(() => !reads("Leave without saving?"));
    await click("Save");
    await until(() => statusBeside("Save") === "Saved");
    expect(db.emails.quote_followup_days).toBe(3);
  });
});
