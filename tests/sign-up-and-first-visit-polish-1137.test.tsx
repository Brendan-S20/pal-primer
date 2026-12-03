// @vitest-environment happy-dom
//
// #1137, sign-up and first-visit polish. One test per item that has code:
//   1. the line under "Create my workspace" named a plan step that does not
//      come next ("Check your email" does);
//   2. "Check your email" had no way to ask for the link again;
//   3. "Not only spaces" read "(met)" on an empty password field;
//   5. address search with no saved business location was biased by the
//      server's own IP address, and a "no location" answer was kept for a
//      minute after the business saved its address.
// Item 4 (the one-off service picker) is in a-one-off-names-its-service-1137.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children?: ReactNode }) =>
    createElement("a", { href: to }, children),
}));

import { signupNextStepLine } from "@/lib/finish-signup";
import {
  CheckYourEmail,
  RESEND_AFTER_FAILED_MS,
  RESEND_AFTER_SENT_MS,
  RESEND_SENT_MESSAGE,
  formatWait,
} from "@/components/CheckYourEmail";
import { PasswordField } from "@/components/PasswordField";
import { SIGNUP_EMAIL_LIMITED, SIGNUP_LINK_QUIET_MS } from "@/lib/auth-entry.functions";

const src = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("1. the line under Create my workspace names what comes next", () => {
  it("a new account is told about the emailed link, not a plan", () => {
    const line = signupNextStepLine({ registered: false, purchaseAllowed: true });
    expect(line).toMatch(/email you a link to set your password/);
    expect(line).not.toMatch(/plan/i);
    // A store build too: the link comes next there as well.
    expect(signupNextStepLine({ registered: false, purchaseAllowed: false })).toBe(line);
  });

  it("a page already signed in to its account goes on to the plan (web only)", () => {
    expect(signupNextStepLine({ registered: true, purchaseAllowed: true })).toMatch(/pick a plan/);
    expect(signupNextStepLine({ registered: true, purchaseAllowed: false })).toBeNull();
  });

  it("Get started draws the line from the helper, never the plan line on its own", () => {
    const page = src("src/routes/get-started.tsx");
    expect(page).not.toMatch(/>\s*Next: pick a plan/);
    expect(page).toMatch(/signupNextStepLine\(\{/);
  });
});

describe("2. Check your email can send the link again", () => {
  const button = () => host.querySelector<HTMLButtonElement>("[data-resend-link]")!;
  const result = () => host.querySelector("[data-resend-result]");
  const render = (onResend: () => Promise<unknown>) =>
    act(() => {
      root.render(createElement(CheckYourEmail, { email: "owner@example.test", onResend }));
    });
  const tick = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  const press = async () => {
    await act(async () => {
      button().click();
    });
    await act(async () => {});
  };

  it("waits out the server's quiet window, shown as a countdown", async () => {
    vi.useFakeTimers();
    const onResend = vi.fn(async () => ({ ok: true }));
    render(onResend);
    // At least a minute, and no shorter than the window in which the server
    // would quietly send nothing.
    expect(RESEND_AFTER_SENT_MS).toBeGreaterThanOrEqual(60_000);
    expect(RESEND_AFTER_SENT_MS).toBeGreaterThanOrEqual(SIGNUP_LINK_QUIET_MS);
    expect(RESEND_AFTER_FAILED_MS).toBeGreaterThanOrEqual(60_000);
    expect(button().disabled).toBe(true);
    expect(button().textContent).toBe("Send the link again in 10:00");
    tick(61_000);
    expect(button().textContent).toBe("Send the link again in 8:59");
    tick(RESEND_AFTER_SENT_MS);
    expect(button().disabled).toBe(false);
    expect(button().textContent).toBe("Send the link again");

    await press();
    expect(onResend).toHaveBeenCalledTimes(1);
    expect(result()?.getAttribute("data-resend-result")).toBe("sent");
    expect(result()?.textContent).toBe(RESEND_SENT_MESSAGE);
    expect(result()?.getAttribute("role")).toBe("status");
    // And the wait starts again.
    expect(button().disabled).toBe(true);
    expect(button().textContent).toMatch(/in (10:00|9:59)$/);
  });

  it("says plainly when the send failed, and lets them try again after a minute", async () => {
    vi.useFakeTimers();
    const onResend = vi.fn(async () => {
      throw new Error("We couldn't create the account just now. Try again.");
    });
    render(onResend);
    tick(RESEND_AFTER_SENT_MS + 1000);
    await press();
    expect(result()?.getAttribute("data-resend-result")).toBe("failed");
    // Not the server's account-creation wording: this was a resend.
    expect(result()?.textContent).toBe(
      "We couldn't send another link just now. Try again in a minute.",
    );
    expect(button().disabled).toBe(true);
    tick(RESEND_AFTER_FAILED_MS + 1000);
    expect(button().disabled).toBe(false);
  });

  it("passes on the email-limit message as it is", async () => {
    vi.useFakeTimers();
    render(async () => {
      throw new Error(SIGNUP_EMAIL_LIMITED);
    });
    tick(RESEND_AFTER_SENT_MS + 1000);
    await press();
    expect(result()?.textContent).toBe(SIGNUP_EMAIL_LIMITED);
  });

  it("Get started asks again through registerAccount with the details it first sent", () => {
    const page = src("src/routes/get-started.tsx");
    expect(page).toMatch(/sentDetails\.current = a;/);
    expect(page).toMatch(/registerAccount\(sentDetails\.current as never\)/);
    expect(page.match(/onResend=\{/g)?.length).toBe(2);
  });

  it("formats the wait as minutes and seconds", () => {
    expect(formatWait(600_000)).toBe("10:00");
    expect(formatWait(59_001)).toBe("1:00");
    expect(formatWait(5_000)).toBe("0:05");
    expect(formatWait(-1)).toBe("0:00");
  });
});

describe("3. no password rule is met by an empty field", () => {
  const renderField = (value: string) =>
    act(() => {
      root.render(createElement(PasswordField, { id: "pw", value, onChange: () => {} }));
    });
  const rules = () =>
    [...host.querySelectorAll("[data-rule]")].map((li) => ({
      id: li.getAttribute("data-rule"),
      met: li.getAttribute("data-met"),
      said: li.textContent,
    }));

  it("an empty field shows every rule as not met yet", () => {
    renderField("");
    expect(rules().length).toBeGreaterThan(0);
    for (const r of rules()) {
      expect(r.met).toBe("false");
      expect(r.said).not.toMatch(/\(met\)/);
    }
  });

  it("and not as broken either, until something is typed", () => {
    renderField("");
    const notBlank = host.querySelector('[data-rule="not-blank"]')!;
    expect(notBlank.className).not.toMatch(/text-destructive/);
  });

  it("typing still ticks the rules a password meets", () => {
    renderField("abc");
    expect(rules().find((r) => r.id === "not-blank")?.met).toBe("true");
    expect(rules().find((r) => r.id === "min-length")?.met).toBe("false");
    renderField("   ");
    expect(rules().find((r) => r.id === "not-blank")?.met).toBe("false");
  });
});

describe("5. address search leans toward the business's area", () => {
  const bodies: Record<string, unknown>[] = [];
  beforeEach(() => {
    bodies.length = 0;
    vi.stubEnv("GOOGLE_PLACES_API_KEY", "test-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        bodies.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ suggestions: [] }), { status: 200 });
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("with no saved location, the US, not the server's IP address", async () => {
    const { googlePlacesProvider, US_BIAS_RECTANGLE } =
      await import("@/lib/address/google-places.server");
    await googlePlacesProvider.autocomplete("100 Test St, Detroit", { bias: null });
    expect(bodies.length).toBeGreaterThan(0);
    for (const b of bodies) expect(b.locationBias).toEqual({ rectangle: US_BIAS_RECTANGLE });
  });

  it("with a saved location, a circle around it, as before", async () => {
    const { googlePlacesProvider } = await import("@/lib/address/google-places.server");
    const detroit = { latitude: 42.33, longitude: -83.05 };
    await googlePlacesProvider.autocomplete("100 Test St, Detroit", { bias: detroit });
    expect(bodies[0].locationBias).toEqual({ circle: { center: detroit, radius: 50_000 } });
    expect(bodies[0].origin).toEqual(detroit);
  });

  it("a business with no location yet is asked again, not kept as nowhere for a minute", async () => {
    const { workspaceBias } = await import("@/lib/address.functions");
    let org: { latitude: number | null; longitude: number | null } = {
      latitude: null,
      longitude: null,
    };
    const chain = (rows: unknown) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "not", "limit"]) q[m] = () => q;
      q.maybeSingle = async () => ({ data: rows });
      q.then = (res: (v: unknown) => unknown) => res({ data: [] });
      return q;
    };
    const supabase = {
      from: (t: string) => (t === "organizations" ? chain(org) : chain([])),
    };
    const orgId = "org-1137-" + Math.random();
    expect(await workspaceBias(supabase, orgId)).toBeNull();
    // Setup step 1 saves (and geocodes) the business address.
    org = { latitude: 42.33, longitude: -83.05 };
    expect(await workspaceBias(supabase, orgId)).toEqual({ latitude: 42.33, longitude: -83.05 });
  });
});
