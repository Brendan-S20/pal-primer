// @vitest-environment happy-dom
//
// Settings → Branding is the one place the business name, logo, color, office
// phone and office email are set. Each card saves only its own fields, so
// Client portal cannot write a stale logo back, and the upload is offered only
// where the database can take it.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SAVED = {
  name: "Maple Street Scoopers",
  contact_phone: "555-010-0199",
  contact_email: "office@maple-street.example",
  contact_address: "12 Elm St, Springfield",
  brand_color: "#123456",
  logo_url: "https://example.test/logo.png",
  portal_reschedule_cutoff_hours: 24,
  portal_allow_self_reschedule: false,
  portal_allow_vacation_hold: true,
  portal_allow_frequency_change: false,
  portal_auto_apply_changes: true,
};

const state = vi.hoisted(() => ({
  upload: false,
  saved: {} as Record<string, unknown>,
}));
const update = vi.fn(async (_: { data: Record<string, unknown> }) => ({}));

vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) =>
    createElement("a", { href: to }, children),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/branding.functions", () => ({
  getLogoUpload: async () => ({ available: state.upload, orgId: "org" }),
}));
vi.mock("@/lib/org.functions", () => ({
  getOrgBranding: async () => ({ ...SAVED, ...state.saved }),
  updateOrgBranding: (a: { data: Record<string, unknown> }) => update(a),
  getMyOrg: vi.fn(),
  setPortalSlug: vi.fn(),
  suggestPortalSlug: vi.fn(),
}));
vi.mock("@/hooks/useMyRole", () => ({ useMyRole: () => ({ role: "owner" }) }));
vi.mock("@/hooks/useMyProfile", () => ({ useMyProfile: () => ({ authEmail: null }) }));
vi.mock("@/components/AddressAutocomplete", () => ({ AddressAutocomplete: () => null }));

import { BrandingCard } from "@/components/settings/BrandingCard";
import { PortalSelfServeCard } from "@/components/settings/ClientPortalCards";
import { logoFileProblem, orgLogoPath } from "@/lib/org-logo";
import {
  COLOR_PROBLEM,
  EMAIL_PROBLEM,
  LOGO_ADDRESS_PROBLEM,
  normalizeLogoUrl,
} from "@/lib/branding-form";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  state.upload = false;
  state.saved = {};
  update.mockClear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function mount(node: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, node));
  });
  for (let i = 0; i < 5; i++)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
}

async function press(label: string) {
  const button = [...host.querySelectorAll("button")].find((b) => b.textContent === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}

async function type(selector: string, value: string) {
  const input = host.querySelector<HTMLInputElement>(selector)!;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Branding is set in one place", () => {
  it("Branding saves the five fields and nothing about the portal", async () => {
    await mount(createElement(BrandingCard));
    await press("Save branding");
    expect(update.mock.calls[0][0].data).toEqual({
      name: SAVED.name,
      brandColor: SAVED.brand_color,
      logoUrl: SAVED.logo_url,
      contactPhone: SAVED.contact_phone,
      contactEmail: SAVED.contact_email,
    });
  });

  it("Client portal links to Branding and cannot write over it", async () => {
    await mount(createElement(PortalSelfServeCard));
    expect(host.textContent).toContain("Logo and colors: Branding");
    expect(host.querySelector('a[href="/settings/branding"]')).not.toBeNull();
    await press("Save portal settings");
    expect(Object.keys(update.mock.calls[0][0].data).sort()).toEqual([
      "contactAddress",
      "portalAllowFrequencyChange",
      "portalAllowSelfReschedule",
      "portalAllowVacationHold",
      "portalAutoApplyChanges",
      "portalRescheduleCutoffHours",
    ]);
  });

  it("a color nobody chose is not saved over a blank one", async () => {
    state.saved = { brand_color: null, logo_url: null };
    await mount(createElement(BrandingCard));
    await press("Save branding");
    expect(update.mock.calls[0][0].data).toMatchObject({ brandColor: null, logoUrl: null });
  });

  it("adds the https:// and the # that were left off", async () => {
    await mount(createElement(BrandingCard));
    await type("#branding-logo-url", " maple-street.example/logo.png ");
    await type("#branding-color-code", "2563eb");
    await press("Save branding");
    expect(update.mock.calls[0][0].data).toMatchObject({
      logoUrl: "https://maple-street.example/logo.png",
      brandColor: "#2563eb",
    });
  });

  it.each([
    ["#branding-logo-url", "logo.png", LOGO_ADDRESS_PROBLEM],
    ["#branding-logo-url", "javascript:alert(1)", LOGO_ADDRESS_PROBLEM],
    ["#branding-color-code", "blue", COLOR_PROBLEM],
    ["#branding-color-code", "#12345", COLOR_PROBLEM],
    ["#branding-email", "office@", EMAIL_PROBLEM],
  ])("saves nothing while %s holds %s, and says why on the field", async (field, value, why) => {
    await mount(createElement(BrandingCard));
    await type(field, value);
    await press("Save branding");
    expect(update).not.toHaveBeenCalled();
    const input = host.querySelector(field)!;
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(input);
    expect(host.querySelector(`#${input.getAttribute("aria-describedby")}`)?.textContent).toBe(why);
  });

  it("goes to the first bad field when there are several", async () => {
    await mount(createElement(BrandingCard));
    await type("#branding-email", "office@");
    await type("#branding-color-code", "blue");
    await press("Save branding");
    expect(document.activeElement?.id).toBe("branding-color-code");
  });

  it("opens the address box to show a bad saved address behind the upload", async () => {
    state.upload = true;
    state.saved = { logo_url: "not an address" };
    await mount(createElement(BrandingCard));
    await press("Save branding");
    expect(update).not.toHaveBeenCalled();
    expect(document.activeElement?.id).toBe("branding-logo-url");
    await type("#branding-logo-url", "https://example.test/new.png");
    expect(host.querySelector("#branding-logo-url")).not.toBeNull();
  });

  it("Branding is in the Settings menu and in search", () => {
    const menu = readFileSync("src/routes/_authenticated/settings.tsx", "utf8");
    expect(menu).toMatch(/title: "Your business",[\s\S]{0,120}?tabs: \[\s*\{ label: "Branding"/);
    const search = readFileSync("src/components/CommandPalette.tsx", "utf8");
    expect(search).toContain('{ label: "Branding", to: "/settings/branding", group: "Settings" }');
  });

  it("saving the signup form keeps the old saved logo and color", () => {
    const src = readFileSync("src/lib/leads.functions.ts", "utf8");
    expect(src).toContain("brandColor: saved.brandColor,");
    expect(src).toContain("logoUrl: saved.logoUrl,");
    expect(src).toContain('if (readError) throw writeRefused(readError, "setLeadFormConfig");');
  });

  it("with no bucket yet, the web address box is the way in", async () => {
    await mount(createElement(BrandingCard));
    expect(host.querySelector("#branding-logo-url")).not.toBeNull();
    expect(host.querySelector('input[type="file"]')).toBeNull();
    expect(host.querySelector("img")?.getAttribute("src")).toBe(SAVED.logo_url);
  });

  it("with the bucket, the upload replaces the box", async () => {
    state.upload = true;
    await mount(createElement(BrandingCard));
    expect(host.querySelector('input[type="file"]')).not.toBeNull();
    expect(host.querySelector("#branding-logo-url")).toBeNull();
    await press("Use a web address instead");
    expect(host.querySelector("#branding-logo-url")).not.toBeNull();
  });

  it("tells a bare domain from a scheme or a file name", () => {
    expect(normalizeLogoUrl("example.com")).toBe("https://example.com");
    expect(normalizeLogoUrl("//cdn.example.com/a.png")).toBe("https://cdn.example.com/a.png");
    expect(normalizeLogoUrl("http://example.com/a.png")).toBe("http://example.com/a.png");
    expect(normalizeLogoUrl("logo.png")).toBe("logo.png");
    expect(normalizeLogoUrl("my logo")).toBe("my logo");
  });

  it("takes PNG, JPG and WebP, never SVG, under the business's own folder", () => {
    for (const type of ["image/png", "image/jpeg", "image/webp"]) {
      expect(logoFileProblem({ type, size: 1000 })).toBeNull();
    }
    expect(logoFileProblem({ type: "image/svg+xml", size: 1000 })).toMatch(/PNG, JPG or WebP/);
    expect(logoFileProblem({ type: "image/png", size: 11 * 1024 * 1024 })).toMatch(/10 MB/);
    expect(orgLogoPath("org", "file")).toBe("org/file.png");
  });

  it("the public listing's name is never filled in for the owner", () => {
    const src = readFileSync("src/routes/_authenticated/settings.directory.tsx", "utf8");
    expect(src).toContain('displayName: p?.display_name ?? "",');
    expect(src).toContain('publicEmail: p?.public_email ?? "",');
    expect(src).toContain('publicPhone: p?.public_phone ?? "",');
  });
});
