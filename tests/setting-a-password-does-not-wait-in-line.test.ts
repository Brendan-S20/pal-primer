import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// #1270. After "Update password" a new owner waited 7.0 s on live. Measured
// from the browser: 0.5 s to save, a fixed 1.5 s pause, ~0.8 s of lookups on
// /auth, 3.2 s inside bootstrapOrganization (the database part of that is
// 32 ms; the rest is a chain of server round trips), 0.3 s to land. These pin
// the two places that were cut, so the waits cannot quietly grow back.

const ROOT = join(import.meta.dirname, "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const handler = (() => {
  const src = read("src/lib/org.functions.ts");
  const start = src.indexOf("export const bootstrapOrganization");
  const end = src.indexOf("export const recordSmsConsent");
  return src.slice(start, end);
})();

describe("bootstrapOrganization does not ask one thing at a time", () => {
  it("reads the auth user once, together with the membership", () => {
    expect(handler.match(/getUserById\(/g)?.length).toBe(1);
    expect(handler).toMatch(/Promise\.all\(\[\s*\(supabaseAdmin as any\)\s*\.from\("user_roles"\)/);
  });

  it("runs the marker, contact, service line and coupon steps together", () => {
    expect(handler).toMatch(
      /Promise\.allSettled\(\[\s*contactStep\(\),\s*markerStep\(\),\s*lineStep\(\),\s*promoStep\(\),?\s*\]\)/,
    );
  });

  it("still fails the signup when the contact email was not saved", () => {
    expect(handler).toMatch(/contactDone\.status === "rejected"\) throw contactDone\.reason/);
    const contact = handler.slice(
      handler.indexOf("const contactStep"),
      handler.indexOf("const lineStep"),
    );
    expect(contact).toContain("await applySignupEmail(");
    expect(contact).not.toContain("catch");
  });

  it("keeps the line and coupon steps from ever failing the signup", () => {
    const line = handler.slice(
      handler.indexOf("const applyRequestedLine"),
      handler.indexOf("One database call"),
    );
    expect(line).toContain("continuing without it");
    expect(handler.slice(handler.indexOf("const promoStep"))).toContain("signup continues");
  });

  it("keeps the invitation check before the organization is made", () => {
    expect(handler.indexOf("pending invitation")).toBeLessThan(
      handler.indexOf('rpc("bootstrap_organization"'),
    );
  });
});

describe("/reset-password hands off quickly", () => {
  const src = read("src/routes/reset-password.tsx");
  it("waits no longer than 600 ms before /auth takes over", () => {
    const ms = Number(src.match(/const HAND_OFF_DELAY_MS = (\d+);/)?.[1]);
    expect(ms).toBeGreaterThan(0);
    expect(ms).toBeLessThanOrEqual(600);
    expect(src).toContain("}, HAND_OFF_DELAY_MS);");
    expect(src).not.toMatch(/\}, 1500\)/);
  });

  it("still says it is taking the person in while it waits", () => {
    expect(src).toContain("Password updated. Taking you in…");
  });
});
