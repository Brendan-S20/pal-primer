/* eslint-disable @typescript-eslint/no-explicit-any */
// A failed read logs its code, never the database's text, which can quote the
// customer's email (the lead form and portal reads filter on it).

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "0f000000-0000-4000-8000-00000000c0de";
const DB_ERROR = {
  code: "57014",
  message: 'could not read row where email = "pat@example.test"',
  details: "Key (email)=(pat@example.test)",
};
const logged = vi.hoisted(() => ({ lines: [] as unknown[][] }));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: () => ({}), rpc: async () => ({ data: ORG, error: null }) },
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ rpc: async () => ({ data: null, error: DB_ERROR }) }),
}));
vi.mock("@/lib/lead-notify.server", () => ({
  notifyOfficeOfNewLead: async () => {},
  notifyOfficeOfRepeatLead: async () => {},
}));

import { handlePublicLeadPost } from "@/routes/api/public/leads";
import { PORTAL_FALLBACK_MESSAGE, portalFailure } from "@/lib/portal-error";

beforeEach(() => {
  logged.lines = [];
  vi.spyOn(console, "error").mockImplementation((...a) => void logged.lines.push(a));
});

describe("failed-read logs hold no address", () => {
  it("the lead form logs the label and the code, no '@'", async () => {
    const res = await handlePublicLeadPost(
      new Request("https://app.test/api/public/leads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          slug: "acme",
          name: "Pat Example",
          email: "pat@example.test",
          phone: "313-555-0142",
          elapsed_ms: 60_000,
        }),
      }),
      { cors: {}, directoryOnly: false },
    );
    expect(res.status).toBe(500);
    const text = JSON.stringify(logged.lines);
    expect(text).toContain("public lead read failed");
    expect(text).toContain("57014");
    expect(text).not.toContain("@");
  });

  it("portalFailure logs the code, no '@', and still throws the same sentence", () => {
    const err = portalFailure(DB_ERROR);
    expect(err.message).toBe(PORTAL_FALLBACK_MESSAGE);
    const text = JSON.stringify(logged.lines);
    expect(text).toContain("57014");
    expect(text).not.toContain("@");
  });
});
