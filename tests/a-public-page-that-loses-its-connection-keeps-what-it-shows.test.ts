import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { COULDNT_REACH, readableError } from "@/lib/readable-error";

/**
 * The same two faults as #1393, on the other pages a customer reaches without
 * signing in:
 *
 *   - the business's sign-up and quote form (SignupFlow) toasted the browser's
 *     "Failed to fetch", or a validator's issue list, as it came back;
 *   - a refetch that failed with the data still in hand swapped the whole page
 *     for its could-not-load card: the sign-up form (and what was typed in
 *     it), the visit tracking map, and the whole client portal.
 */

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const signupFlow = read("src/components/signup/SignupFlow.tsx");
const signupPage = read("src/routes/signup.$slug.tsx");
const track = read("src/routes/track.$token.tsx");
const portal = read("src/routes/portal.$slug.$token.tsx");

describe("the sign-up and quote form, a send that fails", () => {
  it("words every failure through readableError, never e.message", () => {
    expect(signupFlow).not.toMatch(/toast\.error\(e\.message\)/);
    expect(signupFlow).not.toMatch(/\(leadMut\.error as Error\)\.message/);
    expect(signupFlow).not.toMatch(/\(groomTimesQ\.error as Error\)\.message/);
    expect(signupFlow.match(/readableError\([^)]*SEND_FAILED\)/g)?.length).toBe(4);
  });

  it("falls back to the form's own line, unchanged", () => {
    expect(signupFlow).toContain('const SEND_FAILED = "Something went wrong. Please try again.";');
  });

  it("maps the browsers' no-answer words to the existing line, and keeps words as written", () => {
    expect(readableError(new TypeError("Failed to fetch"), "x")).toBe(COULDNT_REACH);
    expect(readableError(new TypeError("Load failed"), "x")).toBe(COULDNT_REACH);
    const issues = JSON.stringify([
      {
        code: "too_small",
        minimum: 5,
        type: "string",
        inclusive: true,
        exact: false,
        message: "String must contain at least 5 character(s)",
        path: ["postal_code"],
      },
    ]);
    expect(readableError(new Error(issues), "x")).toBe("x");
    const said = "We don't serve that ZIP code yet.";
    expect(readableError(new Error(said), "x")).toBe(said);
  });
});

describe("a failed refetch keeps the page it already has", () => {
  it("the sign-up form shows 'not available' only with no form in hand", () => {
    expect(signupPage).toContain("if (!formQ.data) return <Unavailable");
    expect(signupPage).not.toMatch(/formQ\.error \|\| !formQ\.data/);
    expect(signupFlow).toContain("if (!formQ.data) {");
    expect(signupFlow).not.toMatch(/formQ\.error \|\| !formQ\.data/);
  });

  it("the tracking page keeps its map after one failed poll", () => {
    expect(track).toContain("if (q.isError && !q.data) {");
    expect(track).toContain('q.isError && !q.data\n        ? trackingTabTitle("error")');
    expect(track).not.toMatch(/if \(q\.isError\) \{/);
  });

  it("the portal keeps itself on screen after a failed context or client refetch", () => {
    expect(portal).toContain("if (contextQ.isError && !contextQ.data) {");
    expect(portal).not.toMatch(/if \(contextQ\.isError\) \{/);
    expect(portal).toContain("if (!clientQ.data) {");
    expect(portal).not.toMatch(/clientQ\.error \|\| !clientQ\.data/);
  });

  it("React Query keeps the old data when a refetch fails (what the checks rely on)", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let fail = false;
    const queryFn = async () => {
      if (fail) throw new TypeError("Failed to fetch");
      return { found: true };
    };
    const obs = new QueryObserver(qc, { queryKey: ["k"], queryFn });
    const unsub = obs.subscribe(() => undefined);
    await qc.fetchQuery({ queryKey: ["k"], queryFn });
    fail = true;
    await obs.refetch();
    const r = obs.getCurrentResult();
    expect(r.isError).toBe(true);
    expect(r.data).toEqual({ found: true });
    unsub();
  });
});
