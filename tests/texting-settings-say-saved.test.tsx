// @vitest-environment happy-dom
// #1122, third pass: Settings → Texting reads "Unsaved changes" while edits
// wait, "Saved" once the stored draft is back (never after a failed save),
// and asks before leaving with unsaved edits.
//
// The risk on this page is the fields the form works out rather than stores:
// the EIN answer, the hosted mypets website, and the business type picked
// before "No EIN". A good save of each must read "Saved", not a false
// "Unsaved changes" against the row the server sends back.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, Suspense, type ComponentType, type ReactNode } from "react";

vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: (f: unknown) => f,
}));

const HOSTED = "https://mypets.services/acme";
const DRAFT_KEYS = [
  "legal_name",
  "business_type",
  "dba",
  "street",
  "street2",
  "city",
  "region",
  "postal_code",
  "website_url",
  "privacy_url",
  "terms_url",
  "business_email",
  "business_phone",
];

// What the server holds. Saving does what saveTextingDraft does: keeps only
// the draft's own fields (the EIN answer and the type picked before No are
// not among them), trims, and stores a blank as null.
type Row = Record<string, unknown>;
const db = vi.hoisted(() => {
  const fresh = () => ({
    reg: null as Row | null,
    failNext: false,
  });
  return { ...fresh(), fresh };
});
function reset() {
  Object.assign(db, db.fresh());
}
function draft(over: Record<string, unknown> = {}) {
  db.reg = {
    status: "draft",
    updated_at: "2026-12-01T12:00:00Z",
    legal_name: "Acme Yards LLC",
    business_type: "llc",
    dba: "Acme",
    street: "1 Main St",
    city: "Detroit",
    region: "MI",
    postal_code: "48201",
    website_url: `${HOSTED}`,
    privacy_url: `${HOSTED}/privacy`,
    terms_url: `${HOSTED}/terms`,
    business_email: "hi@acme.test",
    business_phone: "+13135550100",
    contacts: [
      {
        first_name: "Jane",
        last_name: "Doe",
        title: "Owner",
        email: "jane@acme.test",
        phone: "+13135550101",
      },
      { first_name: "", last_name: "", title: "", email: "", phone: "" },
    ],
    ...over,
  };
}

vi.mock("@/lib/texting-registration.functions", () => ({
  getTextingRegistration: async () => ({
    registration: db.reg ? structuredClone(db.reg) : null,
    live: false,
    subscribed: true,
    suggestions: {
      businessName: "Acme",
      email: "hi@acme.test",
      phone: "+13135550100",
      address: "1 Main St, Detroit, MI 48201",
      owner: { name: "Jane Doe", email: "jane@acme.test", phone: "+13135550101" },
    },
  }),
  saveTextingDraft: async ({ data }: { data: Row }) => {
    if (db.failNext) {
      db.failNext = false;
      throw new Error("Could not save");
    }
    const row: Row = { ...(db.reg ?? { status: "draft", updated_at: null }) };
    for (const k of DRAFT_KEYS) {
      if (data[k] === undefined) continue;
      const v = data[k];
      row[k] = typeof v === "string" ? v.trim() || null : v;
    }
    row.contacts = data.contacts ?? [];
    db.reg = row;
    return {};
  },
  submitTextingRegistration: async () => ({}),
  checkTextingStatusNow: async () => ({}),
}));
vi.mock("@/lib/texting-hosted-site.functions", () => ({
  getTextingHostedSite: async () => ({ slug: "acme", published: true }),
}));
vi.mock("@/lib/twilio-settings.functions", () => ({
  getOrgTwilioSettings: async () => ({ configured: false }),
}));
vi.mock("@/components/settings/TextingFilingReview", () => ({ TextingFilingReview: () => null }));
vi.mock("@/hooks/useMyRole", () => ({
  usePermissions: () => ({ can: () => true, loading: false }),
  useMyRole: () => ({ role: "owner" }),
}));

import { Route as Texting } from "@/routes/_authenticated/settings.sms";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: { root: Root; el: HTMLElement }[] = [];
async function render(node: ReactNode) {
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  roots.push({ root, el });
  await act(async () => root.render(node));
}
afterEach(async () => {
  for (const { root, el } of roots.splice(0)) {
    await act(async () => root.unmount());
    el.remove();
  }
  document.body.innerHTML = "";
  reset();
});
const tick = () => act(() => new Promise<void>((r) => setTimeout(r, 10)));
async function until(check: () => unknown) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await tick();
  }
  throw new Error(`timed out; the page reads: ${document.body.textContent}`);
}
const reads = (text: string) => (document.body.textContent ?? "").includes(text);
const SAVE = "Save details";
const status = () =>
  [...document.querySelectorAll("button")]
    .find((b) => b.textContent?.trim() === SAVE)
    ?.parentElement?.querySelector('[role="status"]')?.textContent ?? "";
const click = async (name: string) => {
  const b = [...document.querySelectorAll("button")].find((x) => x.textContent?.trim() === name);
  if (!b) throw new Error(`no ${name} button`);
  await act(async () => b.click());
};
async function type(el: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const byId = (id: string) => document.getElementById(id) as HTMLInputElement;
const radio = (name: string, labelStarts: string) =>
  [...document.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${name}"]`)].find(
    (r) => r.closest("label")?.textContent?.trim().startsWith(labelStarts),
  )!;
const pick = async (r: HTMLInputElement) => act(async () => r.click());
const noEin = () => radio("has_ein", "No");
const ownSite = () => radio("texting-site", "I have my own website");

async function open() {
  const root = createRootRoute({ component: () => <Outlet /> });
  const Page = Texting.options.component as ComponentType;
  const page = createRoute({
    getParentRoute: () => root,
    path: "/settings/sms",
    component: () => (
      <Suspense fallback={null}>
        <Page />
      </Suspense>
    ),
  });
  const other = createRoute({
    getParentRoute: () => root,
    path: "/dashboard",
    component: () => <p>The dashboard</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([page, other]),
    history: createMemoryHistory({ initialEntries: ["/settings/sms"] }),
  });
  await render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  // The hosted listing has answered once its line is drawn.
  await until(() => byId("dba") && document.querySelector('[data-testid="texting-read-policies"]'));
  return router;
}

/** Nothing said on open; edit; Unsaved; save; Saved; leave without being asked. */
async function savesAndSaysSo(
  router: { navigate: (o: never) => unknown },
  edit: () => Promise<void>,
  stillOnPage: () => void = () => {},
) {
  expect(status()).toBe("");
  await edit();
  expect(status()).toBe("Unsaved changes");
  await click(SAVE);
  await until(() => status() === "Saved");
  // And it stays Saved once the reload has settled.
  await tick();
  await tick();
  expect(status()).toBe("Saved");
  stillOnPage();
  await act(async () => void router.navigate({ to: "/dashboard" } as never));
  await until(() => reads("The dashboard"));
  expect(reads("Leave without saving?")).toBe(false);
}

describe("Settings, Texting", () => {
  it("a plain edit says Saved once stored, and leaves without asking", async () => {
    draft();
    await savesAndSaysSo(await open(), () => type(byId("dba"), "Acme Yards"));
    expect(db.reg?.dba).toBe("Acme Yards");
  });

  it("text the server trims still reads Saved after saving", async () => {
    draft();
    await savesAndSaysSo(await open(), () => type(byId("city"), "  Ann Arbor  "));
    expect(db.reg?.city).toBe("Ann Arbor");
  });

  it("the hosted website (worked out, never typed) reads Saved after saving", async () => {
    draft();
    await savesAndSaysSo(await open(), () => type(byId("city"), "Ann Arbor"));
    expect(db.reg?.website_url).toBe(HOSTED);
  });

  it("a first save, with nothing stored yet, on the hosted website reads Saved", async () => {
    await savesAndSaysSo(await open(), () => type(byId("dba"), "Acme Yards"));
    expect(db.reg?.status).toBe("draft");
    expect(db.reg?.website_url).toBe(HOSTED);
  });

  it("switching to my own website reads Saved after saving it", async () => {
    draft();
    await savesAndSaysSo(
      await open(),
      async () => {
        await pick(ownSite());
        await type(byId("website_url"), "https://acme.test");
      },
      () => expect(ownSite().checked).toBe(true),
    );
    expect(db.reg?.website_url).toBe("https://acme.test");
  });

  it("my own website saved still blank reads Saved, though it reopens as the hosted page", async () => {
    draft();
    await savesAndSaysSo(
      await open(),
      () => pick(ownSite()),
      () => expect(ownSite().checked).toBe(true),
    );
    expect(db.reg?.website_url).toBe(null);
  });

  it("No EIN, after an LLC was picked, reads Saved and keeps No", async () => {
    draft();
    await savesAndSaysSo(
      await open(),
      () => pick(noEin()),
      () => expect(noEin().checked).toBe(true),
    );
    // The answer and the type picked before it are not stored; what No
    // changes is.
    expect(db.reg?.business_type).toBe("sole_proprietor");
    expect(db.reg?.legal_name).toBe("Jane Doe");
  });

  it("No EIN on a first save, with nothing stored yet, reads Saved and keeps No", async () => {
    await savesAndSaysSo(
      await open(),
      () => pick(noEin()),
      () => expect(noEin().checked).toBe(true),
    );
    expect(db.reg?.business_type).toBe("sole_proprietor");
  });

  it("going back to Yes undoes the change, so nothing reads unsaved", async () => {
    draft();
    await open();
    await pick(noEin());
    expect(status()).toBe("Unsaved changes");
    await pick(radio("has_ein", "Yes"));
    expect(status()).toBe("");
  });

  it("a typed EIN is never part of a draft, so it does not read unsaved", async () => {
    draft();
    await open();
    await type(byId("ein"), "12-3456789");
    expect(status()).toBe("");
  });

  it("asks before leaving unsaved edits, and staying keeps them", async () => {
    draft();
    const router = await open();
    await type(byId("dba"), "Acme Yards");
    await act(async () => void router.navigate({ to: "/dashboard" } as never));
    await until(() => reads("Leave without saving?"));
    await click("Stay on this page");
    await until(() => !reads("Leave without saving?"));
    expect(reads("The dashboard")).toBe(false);
    expect(byId("dba").value).toBe("Acme Yards");
  });

  it("never says Saved after a failed save", async () => {
    draft();
    await open();
    db.failNext = true;
    await type(byId("dba"), "Acme Yards");
    await click(SAVE);
    await until(() => !reads("Saving…"));
    await tick();
    expect(status()).toBe("Unsaved changes");
    expect(db.reg?.dba).toBe("Acme");
  });
});
