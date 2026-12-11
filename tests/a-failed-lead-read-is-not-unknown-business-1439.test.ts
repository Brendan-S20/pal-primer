/* eslint-disable @typescript-eslint/no-explicit-any */
// /api/public/leads: a failed read is not "Unknown business" or "Invalid
// input" (#1439). The org and service reads dropped their errors, so an
// outage told a real business's customer the business or service did not
// exist, and the request was never recorded. It now answers 500 with the
// form's existing "Something went wrong. Please try again." A business or
// service that truly does not exist keeps its answer.

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "0f000000-0000-4000-8000-00000000c0de";
const SVC = "0f000000-0000-4000-8000-0000000005e1";
const DB_ERROR = { message: "canceling statement due to statement timeout" };
const h = vi.hoisted(() => ({
  orgRpc: "ok" as "ok" | "error" | "none",
  dirRpc: "ok" as "ok" | "error",
  services: "ok" as "ok" | "error" | "none",
  inserts: 0,
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from(table: string) {
      const q: any = {
        select: () => q,
        eq: () => q,
        gte: () => q,
        order: () => q,
        limit: () => q,
        maybeSingle: async () =>
          table === "services"
            ? h.services === "error"
              ? { data: null, error: DB_ERROR }
              : {
                  data:
                    h.services === "none"
                      ? null
                      : { id: SVC, name: "Walk", service_line: "dog_walking", price_unit: "visit" },
                  error: null,
                }
            : { data: null, error: null },
        insert: () => {
          h.inserts += 1;
          return {
            select: () => ({ single: async () => ({ data: { id: "lead-1" }, error: null }) }),
          };
        },
      };
      return q;
    },
    rpc: async () =>
      h.dirRpc === "error" ? { data: null, error: DB_ERROR } : { data: ORG, error: null },
  },
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: async () =>
      h.orgRpc === "error"
        ? { data: null, error: DB_ERROR }
        : { data: h.orgRpc === "none" ? [] : [{ id: ORG }], error: null },
  }),
}));
vi.mock("@/lib/lead-notify.server", () => ({
  notifyOfficeOfNewLead: async () => {},
  notifyOfficeOfRepeatLead: async () => {},
}));
vi.mock("@/lib/service-line-availability.server", () => ({
  loadServiceLineAvailability: async () => ({}),
}));

import { handlePublicLeadPost } from "@/routes/api/public/leads";

const post = (over: Record<string, unknown>) =>
  handlePublicLeadPost(
    new Request("https://app.test/api/public/leads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Pat Example",
        email: "pat@example.test",
        phone: "313-555-0142",
        elapsed_ms: 60_000,
        ...over,
      }),
    }),
    { cors: {}, directoryOnly: false },
  );
const SENTENCE = "Something went wrong. Please try again.";

beforeEach(() => {
  h.orgRpc = "ok";
  h.dirRpc = "ok";
  h.services = "ok";
  h.inserts = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST /api/public/leads read failures", () => {
  it("a failed business lookup is a 500 with the form's sentence", async () => {
    h.orgRpc = "error";
    const res = await post({ slug: "acme" });
    expect(res.status).toBe(500);
    expect(((await res.json()) as any).error).toBe(SENTENCE);
    expect(h.inserts).toBe(0);
  });

  it("a failed directory lookup is a 500 with the form's sentence", async () => {
    h.dirRpc = "error";
    const res = await post({ directory_slug: "acme", location: "48104" });
    expect(res.status).toBe(500);
    expect(((await res.json()) as any).error).toBe(SENTENCE);
  });

  it("a failed service read is a 500, not 'Invalid input'", async () => {
    h.services = "error";
    const res = await post({ slug: "acme", service_id: SVC });
    expect(res.status).toBe(500);
    expect(((await res.json()) as any).error).toBe(SENTENCE);
    expect(h.inserts).toBe(0);
  });

  it("an unknown business is still 404 'Unknown business'", async () => {
    h.orgRpc = "none";
    const res = await post({ slug: "nobody" });
    expect(res.status).toBe(404);
    expect(((await res.json()) as any).error).toBe("Unknown business");
  });

  it("a service this business does not have is still 400 'Invalid input'", async () => {
    h.services = "none";
    const res = await post({ slug: "acme", service_id: SVC });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toBe("Invalid input");
  });
});
