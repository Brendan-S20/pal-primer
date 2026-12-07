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

const state = vi.hoisted(() => ({ upload: false }));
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
  getOrgBranding: async () => SAVED,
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

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  state.upload = false;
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
