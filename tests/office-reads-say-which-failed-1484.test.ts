// The end of #1484: a refused read says which thing failed. Database text is
// logged by code and never reaches a screen.

import { inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NOT_LOADED_MESSAGE, pageReadRefused } from "@/lib/portal-error";

const DB_TEXT = "permission denied for table office_secret_table";

afterEach(() => vi.restoreAllMocks());

describe("pageReadRefused", () => {
  it("database text becomes the did-not-load sentence, logged by code only", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const e = pageReadRefused({ message: DB_TEXT, code: "42501" }, "somewhere");
    expect(e.message).toBe(NOT_LOADED_MESSAGE);
    expect(inspect(log.mock.calls)).not.toContain("office_secret_table");
  });

  it.each(["Not authorized", "Your access to this business is turned off."])(
    "keeps our own sentence: %s",
    (message) => {
      expect(pageReadRefused({ message }, "somewhere").message).toBe(message);
    },
  );
});

describe("the texting consent check", () => {
  it.each([
    ["assertAccountHolderConsented", "That didn't save. Try again in a minute."],
    ["readAccountTextConsent", NOT_LOADED_MESSAGE],
    ["withdrawAccountTextConsent", "write_not_saved"],
  ])("%s says the sentence for how it was reached", async (name, expected) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const chain: any = {};
    for (const k of ["from", "select", "eq"]) chain[k] = () => chain;
    chain.maybeSingle = async () => ({ data: null, error: { message: DB_TEXT, code: "42501" } });
    vi.doMock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: chain }));
    const mod: any = await import("@/lib/account-texts.server");
    const thrown: Error = await mod[name]("org", "+13135550100").catch((e: Error) => e);
    expect(thrown.message).toContain(expected);
    expect(thrown.message).not.toContain("office_secret_table");
  });
});
