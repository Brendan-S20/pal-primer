// #1173: a new owner opened the "Set your password" link (Auth sets the
// user's email_confirmed_at, nothing on the org), then setup step 6 and the
// Payments page still said "verify your email", because they read only
// organizations.email_verified_at. Either confirmation now counts.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isEmailVerified, readAuthConfirmedAt } from "@/lib/verify-email-copy";

describe("isEmailVerified", () => {
  it("is true once the set-password link confirmed the address", () => {
    expect(isEmailVerified(null, "2026-12-04T14:00:00Z")).toBe(true);
  });
  it("is true once the app's own verify link set the org flag", () => {
    expect(isEmailVerified("2026-12-04T14:00:00Z", null)).toBe(true);
  });
  it("is false when neither link was opened", () => {
    expect(isEmailVerified(null, null)).toBe(false);
    expect(isEmailVerified(undefined, undefined)).toBe(false);
  });
});

describe("every reader of the flag also asks Auth", () => {
  const read = (f: string) => readFileSync(`src/lib/${f}`, "utf8");
  it("setup step 6 and the Payments status use isEmailVerified", () => {
    expect(read("onboarding.functions.ts")).toContain("isEmailVerified(o.email_verified_at");
    expect(read("stripe-connect.functions.ts")).toContain(
      "isEmailVerified(data?.email_verified_at",
    );
  });
  it("no reader tests the org flag alone", () => {
    expect(read("onboarding.functions.ts")).not.toContain("Boolean(o.email_verified_at)");
    expect(read("stripe-connect.functions.ts")).not.toContain("!!data?.email_verified_at");
    expect(read("stripe-connect.functions.ts")).not.toContain("!data?.email_verified_at");
  });
});

describe("readAuthConfirmedAt never breaks its caller", () => {
  it("reads the confirmed time", async () => {
    const c = { auth: { getUser: async () => ({ data: { user: { email_confirmed_at: "t" } } }) } };
    expect(await readAuthConfirmedAt(c)).toBe("t");
  });
  it("is null for a client with no auth, a throw, or a rejection", async () => {
    expect(await readAuthConfirmedAt({})).toBeNull();
    expect(await readAuthConfirmedAt(null)).toBeNull();
    expect(
      await readAuthConfirmedAt({
        auth: {
          getUser: () => {
            throw new Error("x");
          },
        },
      }),
    ).toBeNull();
    expect(
      await readAuthConfirmedAt({ auth: { getUser: () => Promise.reject(new Error("x")) } }),
    ).toBeNull();
  });
});
