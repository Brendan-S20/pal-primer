// The parts of client agreements that need no database. The rules themselves
// (who reads, what cannot change) are in
// tests/integration/a-client-signs-the-business-terms.db.test.ts.
import { describe, expect, it } from "vitest";
import {
  agreementInput,
  agreementsNotSetUp,
  signInput,
  signedCopyHtml,
  unsigned,
  type Agreement,
} from "@/lib/agreements";
import { loadPortalAgreements, signFromPortal } from "@/lib/portal-agreements.server";
import { loadUnsignedRequired } from "@/lib/agreements-read.server";
import { canAccess } from "@/hooks/useMyRole";

const agreement = (over: Partial<Agreement> = {}): Agreement => ({
  id: "a",
  title: "Waiver",
  body: "text",
  version: 2,
  required: true,
  active: true,
  ...over,
});

/** Every query answers what its table is given. */
function fakeDb(tables: Record<string, { data?: unknown; error?: unknown }>) {
  return {
    from: (name: string) => {
      const q: any = {
        select: () => q,
        eq: () => q,
        in: () => q,
        order: () => q,
        then: (ok: (v: unknown) => unknown) => ok({ data: null, error: null, ...tables[name] }),
      };
      return q;
    },
  };
}

const missing = { error: { code: "PGRST205", message: "no such table" } };
const session = { clientId: "c", organizationId: "o" };

describe("what still needs a signature", () => {
  it("is the current version of each active agreement", () => {
    const a = agreement();
    expect(unsigned([a], [])).toEqual([a]);
    expect(unsigned([a], [{ agreementId: "a", version: 1 }])).toEqual([a]);
    expect(unsigned([a], [{ agreementId: "a", version: 2 }])).toEqual([]);
    expect(unsigned([agreement({ active: false })], [])).toEqual([]);
  });
});

describe("before the migration is applied", () => {
  it("the portal and the visit screens show nothing, and do not fail", async () => {
    const db = fakeDb({
      clients: { data: [{ id: "c", organization_id: "o" }] },
      client_agreements: missing,
      agreement_signatures: missing,
    });
    expect(await loadPortalAgreements(db, session)).toEqual({ unsigned: [], signed: [] });
    expect(await loadUnsignedRequired(db, ["c"])).toEqual({});
    expect(agreementsNotSetUp({ code: "42501" })).toBe(false);
  });
});

describe("a read that fails", () => {
  it("is an error, never 'nobody has signed'", async () => {
    const db = fakeDb({
      clients: { data: [{ id: "c", organization_id: "o" }] },
      client_agreements: {
        data: [{ id: "a", organization_id: "o", active: true, version: 1, title: "W" }],
      },
      agreement_signatures: { error: { code: "57014", message: "timeout" } },
    });
    await expect(loadUnsignedRequired(db, ["c"])).rejects.toThrow("timeout");
    await expect(loadPortalAgreements(db, session)).rejects.toThrow(/couldn't load/);
  });
});

describe("what arrives from a browser", () => {
  const ok = {
    token: "00000000-0000-4000-8000-000000000001",
    agreementId: "00000000-0000-4000-8000-000000000002",
    version: 1,
    name: "Dana Client",
    agreed: true,
  };
  it("needs a full name and the tick", () => {
    expect(signInput.safeParse(ok).success).toBe(true);
    expect(signInput.safeParse({ ...ok, agreed: false }).success).toBe(false);
    expect(signInput.safeParse({ ...ok, name: "  " }).success).toBe(false);
    expect(signInput.safeParse({ ...ok, name: "x".repeat(121) }).success).toBe(false);
  });
  it("needs words in an agreement, within the limit", () => {
    const a = { title: "T", body: "words", required: false, active: true };
    expect(agreementInput.safeParse(a).success).toBe(true);
    expect(agreementInput.safeParse({ ...a, body: " \n " }).success).toBe(false);
    expect(agreementInput.safeParse({ ...a, body: "x".repeat(20001) }).success).toBe(false);
  });
  it("keeps the words exactly, since their hash is stored", () => {
    const body = "  indented\n";
    expect(agreementInput.parse({ title: "T", body, required: false, active: true }).body).toBe(
      body,
    );
  });
});

describe("a refused signature", () => {
  it("never shows the database's own message", async () => {
    const db = { rpc: async () => ({ error: { message: "relation secret_table broke" } }) };
    await expect(
      signFromPortal(db, session, {
        agreementId: "a",
        version: 1,
        name: "Dana",
        ip: null,
        userAgent: null,
      }),
    ).rejects.toThrow("We couldn't save your signature. Try again.");
  });
});

describe("the printed copy", () => {
  it("escapes everything typed into it", () => {
    const html = signedCopyHtml(
      {
        id: "s",
        agreementId: "a",
        version: 3,
        title: "<script>alert(1)</script>",
        body: "a < b & <img src=x onerror=alert(1)>",
        bodySha256: "abc",
        signerName: '"><script>x</script>',
        signedAt: "2026-12-08T12:00:00Z",
      },
      "<b>Client</b>",
      "Dec 8",
    );
    expect(html).not.toMatch(/<script|<img|<b>Client/);
    expect(html).toContain("a &lt; b &amp; &lt;img");
    expect(html).toContain("Version 3");
  });
});

describe("Settings → Agreements", () => {
  it("is for the office, not a technician or a dispatcher", () => {
    expect(canAccess("owner", "/settings/agreements")).toBe(true);
    expect(canAccess("office_manager", "/settings/agreements")).toBe(true);
    expect(canAccess("tech", "/settings/agreements")).toBe(false);
    expect(canAccess("dispatcher", "/settings/agreements")).toBe(false);
  });
});
