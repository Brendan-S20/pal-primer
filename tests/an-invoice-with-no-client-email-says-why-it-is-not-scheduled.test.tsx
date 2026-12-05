// #1174 item 2: an auto invoice for a client with no email read "Open" with no
// "Scheduled" label. The grace hold is still stamped (send_after); the screens
// withhold "Scheduled" because nothing can be emailed (#1065). The notice now
// says that, in plain words.
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));

import { InvoiceNoEmailNotice } from "@/components/InvoiceNoEmailNotice";

describe("no-email invoice notice", () => {
  it("says it is not scheduled because the client has no email", () => {
    const out = renderToStaticMarkup(<InvoiceNoEmailNotice clientId="c1" hasPayLink />);
    expect(out).toContain("Not scheduled to send");
    expect(out).toContain("no email address");
    expect(out).toContain("Add an email");
  });
});
