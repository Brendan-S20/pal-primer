// #1011, demo-org owner pass: an overdue invoice that never went out still
// read "Scheduled to send Wed, Nov 4" on the invoice list, a date in the past.
// The drawer already said "Not sent"; the list row and the phone card now agree.
/* eslint-disable @typescript-eslint/no-explicit-any -- module mocks stand in for router and hook types */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sendNowDescription } from "@/lib/invoice-send-state";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/hooks/useOrgToday", () => ({
  useOrgToday: () => "2026-11-28",
  useOrgTimezone: () => "America/Detroit",
}));
vi.mock("@/components/RowActions", () => ({ RowActions: () => null }));

import { InvoiceCard, InvoiceRow, type InvoiceRowData } from "@/components/InvoiceRow";

beforeEach(() => {
  vi.stubGlobal("React", React);
});

const held: InvoiceRowData = {
  id: "inv-1",
  status: "open",
  kind: "service",
  currency: "usd",
  total_cents: 2500,
  period_start: null,
  period_end: null,
  due_on: "2026-11-16",
  send_after: "2026-11-04",
  sent_at: null,
  public_token: "tok",
  clients: { display_name: "Pat", primary_email: "pat@example.com" } as any,
};

describe.each([
  ["table row", InvoiceRow],
  ["phone card", InvoiceCard],
])("the invoice %s", (_name, Component: any) => {
  const html = (over: Partial<InvoiceRowData> = {}) =>
    renderToStaticMarkup(createElement(Component, { invoice: { ...held, ...over }, onOpen() {} }));

  it.each([
    ["has passed", "2026-11-04"],
    ["was yesterday", "2026-11-27"],
    ["is today", "2026-11-28"],
  ])("says Not sent when the send date %s", (_when, send_after) => {
    const out = html({ send_after });
    expect(out).toContain("Not sent");
    expect(out).not.toContain("Scheduled");
  });

  it("promises the date while it is still ahead", () => {
    const out = html({ send_after: "2026-11-29" });
    expect(out).toContain("Scheduled to send Sun, Nov 29");
    expect(out).not.toContain("Not sent");
  });

  it.each(["2026-11-04", "2026-11-29"])(
    "keeps the no-address label for a send date of %s",
    (send_after) => {
      const out = html({
        send_after,
        clients: { display_name: "Pat", primary_email: null } as any,
      });
      expect(out).toContain("Can&#x27;t email: no address");
      expect(out).not.toContain("Not sent");
      expect(out).not.toContain("Scheduled");
    },
  );

  it.each([
    ["sent", { sent_at: "2026-11-05T15:00:00Z" }],
    ["paid", { status: "paid" }],
    ["void", { status: "void" }],
    ["never held (a manual invoice)", { send_after: null }],
  ])("adds neither label to an invoice that is %s", (_why, over) => {
    const out = html(over);
    expect(out).not.toContain("Not sent");
    expect(out).not.toContain("Scheduled");
  });
});

describe("the Send this invoice now? confirm", () => {
  const body = (send_after: string) =>
    sendNowDescription(
      { status: "open", sent_at: null, send_after },
      "2026-11-28",
      "Pat",
      "the date",
    );

  it("a date still ahead is one the send gets ahead of", () => {
    expect(body("2026-11-29")).toBe(
      "This emails the invoice to Pat right away, ahead of its scheduled send date (the date). It won't be sent again automatically.",
    );
  });

  it.each(["2026-11-04", "2026-11-28"])("a send date of %s is not ahead", (day) => {
    expect(body(day)).toBe(
      "This emails the invoice to Pat right away. Its send date (the date) has arrived and it is not marked sent. It won't be sent again automatically.",
    );
  });

  it.each(["src/components/InvoiceDrawer.tsx", "src/routes/_authenticated/invoices.index.tsx"])(
    "%s takes its wording from the shared rule",
    (file) => {
      const src = readFileSync(file, "utf8");
      expect(src).toMatch(/description: sendNowDescription\(/);
      expect(src).not.toContain("ahead of its scheduled send date");
    },
  );
});
