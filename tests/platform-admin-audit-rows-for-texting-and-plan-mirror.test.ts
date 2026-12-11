// @vitest-environment happy-dom
// #1129 items 4 and 5: two platform admin actions wrote no audit row on
// failure (mirrorPlatformPlan) or at all (activateTextingForOrg), and the
// Health page did not say which build it was running.
//
// Driven through the shipped handlers with the edges faked: the server
// function wrapper, the service-role client, Twilio and Stripe. No network.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ORG = "11111111-1111-4111-8111-111111111111";
const PLAN = "22222222-2222-4222-8222-222222222222";
const ADMIN = "admin-1";

vi.mock("@tanstack/react-start", async (importOriginal) => {
  const actual: any = await importOriginal();
  const chain: any = {
    middleware: () => chain,
    inputValidator: (v: any) => ((chain._v = v), chain),
    handler: (h: any) => {
      const fn: any = async (arg: any) => h({ data: chain._v ? chain._v(arg.data) : arg.data, context });
      return fn;
    },
  };
  return { ...actual, createServerFn: () => ({ ...chain }) };
});
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));

const context = {
  userId: ADMIN,
  supabase: { rpc: async () => ({ data: true, error: null }) },
};

type Audit = Record<string, any>;
let audits: Audit[];
let insertError: { message: string } | null;
let planUpdateError: { message: string } | null;
let planRow: Record<string, any> | null;
let planReadError: { message: string } | null;

const admin = {
  from(table: string) {
    if (table === "platform_admin_audit") {
      return {
        insert: async (row: Audit) => {
          if (insertError) return { error: insertError };
          audits.push(row);
          return { error: null };
        },
      };
    }
    // platform_plans: select().eq().maybeSingle(), update().eq()
    return {
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: planReadError ? null : planRow, error: planReadError }) }) }),
      update: () => ({ eq: async () => ({ error: planUpdateError }) }),
    };
  },
};
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: admin }));

let opsResult: any;
vi.mock("@/lib/twilio-provisioning.server", () => ({
  opsActivateTexting: async () => {
    if (opsResult instanceof Error) throw opsResult;
    return opsResult;
  },
  scrub: (t: string) => t.replace(/\b[A-Z]{2}[0-9a-fA-F]{32}\b/g, "[id]"),
}));

let mirrorOutcome: any;
vi.mock("@/lib/stripe-client.server", () => ({ makeStripe: async () => ({}) }));
vi.mock("@/lib/platform-plan-stripe.server", () => {
  class PlanMirrorRefusal extends Error {}
  return {
    PlanMirrorRefusal,
    mirrorPlanToStripe: async () => {
      if (mirrorOutcome instanceof Error) throw mirrorOutcome;
      return mirrorOutcome;
    },
  };
});

const SECRET = "sk_live_51Habcdefghijklmnop";
const SID = "AC" + "a".repeat(32);

beforeEach(() => {
  audits = [];
  insertError = null;
  planUpdateError = null;
  planReadError = null;
  planRow = { id: PLAN, slug: "pro", stripe_product_id: null };
  mirrorOutcome = {
    productId: "prod_1",
    priceIdByColumn: { stripe_price_id: "price_1" },
    created: ["product", "price"],
    reused: [],
    skipped: [],
  };
  process.env.STRIPE_SECRET_KEY = SECRET;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("activateTextingForOrg", () => {
  it("writes an activate_texting row on success, scoped to the org", async () => {
    opsResult = { status: "in_review", live: false };
    const { activateTextingForOrg } = await import("@/lib/texting-ops.functions");
    await expect((activateTextingForOrg as any)({ data: { organizationId: ORG } })).resolves.toEqual(opsResult);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actor_user_id: ADMIN,
      organization_id: ORG,
      action: "activate_texting",
      after_json: { status: "in_review", live: false },
    });
  });

  it("writes an activate_texting_failed row with the scrubbed message, and still throws it", async () => {
    opsResult = new Error(`Twilio said no for ${SID}`);
    const { activateTextingForOrg } = await import("@/lib/texting-ops.functions");
    await expect((activateTextingForOrg as any)({ data: { organizationId: ORG } })).rejects.toThrow("[id]");
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ organization_id: ORG, action: "activate_texting_failed" });
    expect(JSON.stringify(audits[0])).not.toContain(SID);
  });

  it("does not fail the action when the audit insert returns an error, and logs it", async () => {
    opsResult = { status: "approved", live: true };
    insertError = { message: "rls says no" };
    const { activateTextingForOrg } = await import("@/lib/texting-ops.functions");
    await expect((activateTextingForOrg as any)({ data: { organizationId: ORG } })).resolves.toEqual(opsResult);
    expect(console.error).toHaveBeenCalledWith("audit row activate_texting not written", "rls says no");
  });
});

describe("mirrorPlatformPlan failure rows", () => {
  const run = async () => {
    const { mirrorPlatformPlan } = await import("@/lib/platform.functions");
    return (mirrorPlatformPlan as any)({ data: { planId: PLAN } });
  };
  const failed = () => audits.filter((a) => a.action === "mirror_plan_to_stripe_failed");

  it("keeps the existing success row and writes no failure row", async () => {
    await run();
    expect(audits.map((a) => a.action)).toEqual(["mirror_plan_to_stripe"]);
  });

  it("no Stripe key", async () => {
    delete process.env.STRIPE_SECRET_KEY;
    await expect(run()).rejects.toThrow("STRIPE_SECRET_KEY is not set");
    expect(failed()).toHaveLength(1);
  });

  it("plan not found", async () => {
    planRow = null;
    await expect(run()).rejects.toThrow("Plan not found.");
    expect(failed()[0].after_json.problem).toBe("Plan not found.");
  });

  it("Stripe error: row carries the problem, with the key redacted", async () => {
    mirrorOutcome = new Error(`Invalid API Key provided: ${SECRET}`);
    await expect(run()).rejects.toThrow();
    expect(failed()).toHaveLength(1);
    expect(JSON.stringify(failed()[0])).not.toContain(SECRET);
    expect(failed()[0].after_json.problem).toContain("[key]");
  });

  it("ids not saved after Stripe objects exist: row lists what was created", async () => {
    planUpdateError = { message: "write failed" };
    await expect(run()).rejects.toThrow("saving their ids failed");
    expect(failed()[0].after_json).toMatchObject({ product_id: "prod_1", created: ["product", "price"] });
    expect(audits.some((a) => a.action === "mirror_plan_to_stripe")).toBe(false);
  });

  // #1480: database text goes to the log only; Stripe's own text stays on screen.
  it("a failed plan read shows one sentence and logs the database's text", async () => {
    planReadError = { message: 'relation "public.platform_plans" does not exist' };
    await expect(run()).rejects.toThrow(new Error("The plan could not be saved. Try again."));
    expect(console.error).toHaveBeenCalledWith(
      "plan mirror: plan read failed",
      'relation "public.platform_plans" does not exist',
    );
  });

  it("ids not saved: the sentence carries none of the database's text", async () => {
    planUpdateError = { message: 'new row violates row-level security policy for table "platform_plans"' };
    const err: Error = await run().catch((e: Error) => e);
    expect(err.message).toContain("saving their ids failed.");
    expect(err.message).not.toContain("platform_plans");
    expect(err.message).not.toContain("row-level security");
    expect(console.error).toHaveBeenCalledWith(
      "plan pro: stripe objects created but ids not saved",
      'new row violates row-level security policy for table "platform_plans"',
    );
  });

  it("Stripe's own text stays on screen", async () => {
    mirrorOutcome = new Error("No such price: 'price_123'; a similar object exists in test mode");
    await expect(run()).rejects.toThrow("No such price: 'price_123'");
  });

  it("a failed audit insert is logged and the original problem still surfaces", async () => {
    planRow = null;
    insertError = { message: "rls says no" };
    await expect(run()).rejects.toThrow("Plan not found.");
    expect(console.error).toHaveBeenCalledWith("audit row mirror_plan_to_stripe_failed not written", "rls says no");
  });

  it("no row contains the secret key anywhere", async () => {
    mirrorOutcome = new Error(`bad key ${SECRET}`);
    await expect(run()).rejects.toThrow();
    expect(JSON.stringify(audits)).not.toContain(SECRET);
  });
});

describe("labels and Health build line", () => {
  it("the new actions have plain labels", async () => {
    const { humanizeAuditAction } = await import("@/lib/humanize");
    expect(humanizeAuditAction("activate_texting")).toBe("Activated texting");
    expect(humanizeAuditAction("activate_texting_failed")).toBe("Texting activation failed");
    expect(humanizeAuditAction("mirror_plan_to_stripe_failed")).toBe("Plan mirror to Stripe failed");
  });

  const FULL = "07785110c4c5b51a319bda459511c973d2395637";
  const docWith = (attrs: string) => {
    const doc = new DOMParser().parseFromString(`<html><head><script defer ${attrs}></script></head></html>`, "text/html");
    return doc;
  };

  it("the served data-commit-sha wins over the release label", async () => {
    const { buildCommit } = await import("@/lib/build-commit");
    expect(buildCommit("houndstack@abcdef123456", docWith(`data-commit-sha="${FULL}"`))).toEqual({
      short: "0778511",
      url: `https://github.com/Brendan-S20/pal-primer/commit/${FULL}`,
    });
  });

  it("falls back to the release label, then to null", async () => {
    const { buildCommit } = await import("@/lib/build-commit");
    expect(buildCommit("houndstack@07785110abcd", docWith(`src="/x.js"`))?.short).toBe("0778511");
    expect(buildCommit("", docWith(`src="/x.js"`))).toBeNull();
    expect(buildCommit("custom-release", docWith(`src="/x.js"`))).toBeNull();
    expect(buildCommit(undefined, docWith(`src="/x.js"`))).toBeNull();
  });

  it("an invalid served value is ignored", async () => {
    const { buildCommit } = await import("@/lib/build-commit");
    for (const bad of ["", "xyz", "abc12", "07785110; drop", "g".repeat(40), "a".repeat(41)]) {
      expect(buildCommit("houndstack@abcdef123456", docWith(`data-commit-sha="${bad}"`))?.short).toBe("abcdef1");
    }
  });

  it("reads only data-commit-sha, never the context token", async () => {
    const { servedCommitSha } = await import("@/lib/build-commit");
    const doc = docWith(`data-commit-sha="${FULL}" data-context-token="SECRET-TOKEN"`);
    const el = doc.querySelector("script")!;
    const read: string[] = [];
    const orig = el.getAttribute.bind(el);
    el.getAttribute = (n: string) => (read.push(n), orig(n));
    expect(servedCommitSha(doc)).toBe(FULL);
    expect(read).toEqual(["data-commit-sha"]);
    const src = readFileSync(join(import.meta.dirname, "..", "src/lib/build-commit.ts"), "utf8");
    expect(src.replace(/\/\/.*$/gm, "")).not.toMatch(/context-token|dataset|attributes/);
  });

  it("Health shows the build line", () => {
    const src = readFileSync(join(import.meta.dirname, "..", "src/routes/platform.health.tsx"), "utf8");
    expect(src).toContain("buildCommit()");
  });
});
