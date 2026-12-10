// @vitest-environment happy-dom
//
// #1401: /signup/{slug} said "This page isn't available. Check the link with
// the business that sent it to you." when the browser's lookup FAILED, as
// well as when it answered no business. A prospect on a bad connection was
// told the link was wrong and went back to the business about a link that
// was fine. Brendan approved the words on 2026-12-10:
//
//   failed lookup, nothing to show   "This page didn't load."
//                                     "Check your connection and try again."
//   no business on the link           "This page isn't available" (unchanged)
//   failed refetch, form on screen    the form stays, and what was typed in it
//
// The route's page is MOUNTED here with the router's hooks and the booking
// form stubbed; the lookup is a stub the test answers.

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SLUG = "riverbend";
const page = vi.hoisted(() => ({ loaded: null as unknown, lookup: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({
    options,
    useParams: () => ({ slug: SLUG }),
    useSearch: () => ({}),
    useLoaderData: () => ({ form: page.loaded }),
  }),
  notFound: () => new Error("not found"),
  ScriptOnce: () => null,
  Link: ({ children }: { children?: ReactNode }) => createElement("a", null, children),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/signup.functions", () => ({
  getPublicSignupForm: (args: unknown) => page.lookup(args),
}));
vi.mock("@/components/signup/SignupFlow", () => ({
  SIGNUP_FORM_STALE_MS: 5 * 60_000,
  SignupFlow: () => createElement("form", { "data-booking-form": "" }, "THE BOOKING FORM"),
}));

import { Route } from "@/routes/signup.$slug";
import { normalizeFormConfig } from "@/lib/new-customer-form";

const FORM = {
  name: "Riverbend Pet Care",
  logoUrl: null,
  brandColor: null,
  form: normalizeFormConfig(null),
  instantStart: false,
  services: [],
  lines: [],
  contact: { phone: null, email: null },
  serviceArea: null,
};

const FAILED = ["This page didn't load.", "Check your connection and try again."];
const WRONG_LINK = [
  "This page isn't available",
  "Check the link with the business that sent it to you.",
];

let root: Root | null = null;
let host: HTMLDivElement;
let qc: QueryClient;

async function mount(component: ComponentType) {
  qc = new QueryClient();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client: qc }, createElement(component)));
  });
  await settle();
}

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
}

const text = () => host.textContent ?? "";
const page_ = () =>
  (Route as unknown as { options: { component: ComponentType } }).options.component;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host?.remove();
  page.loaded = null;
  page.lookup.mockReset();
});

describe("a booking link whose lookup failed says it didn't load", () => {
  it("a failed lookup with nothing to show: the approved words, not the wrong-link card", async () => {
    page.lookup.mockRejectedValue(new Error("Failed to fetch"));
    await mount(page_());
    for (const w of FAILED) expect(text()).toContain(w);
    for (const w of WRONG_LINK) expect(text()).not.toContain(w);
    expect(host.querySelector("h1")?.textContent).toBe("This page didn't load.");
    expect(host.querySelector("h1 + p")?.textContent).toBe("Check your connection and try again.");
    expect(host.querySelectorAll("button")).toHaveLength(0);
  });

  it("a lookup that answers no business keeps the wrong-link card", async () => {
    page.lookup.mockResolvedValue(null);
    await mount(page_());
    for (const w of WRONG_LINK) expect(text()).toContain(w);
    for (const w of FAILED) expect(text()).not.toContain(w);
  });

  it("a link the loader found no business for (404) keeps the wrong-link card", async () => {
    const notFound = (Route as unknown as { options: { notFoundComponent: ComponentType } }).options
      .notFoundComponent;
    await mount(notFound);
    for (const w of WRONG_LINK) expect(text()).toContain(w);
    for (const w of FAILED) expect(text()).not.toContain(w);
  });

  it("a failed refetch with the form on screen keeps the form", async () => {
    page.loaded = FORM;
    page.lookup.mockRejectedValue(new Error("Failed to fetch"));
    await mount(page_());
    expect(text()).toContain("THE BOOKING FORM");
    await act(async () => {
      await qc.refetchQueries({ queryKey: ["signup-form", SLUG] });
    });
    await settle();
    expect(page.lookup).toHaveBeenCalled();
    expect(qc.getQueryState(["signup-form", SLUG])?.status).toBe("error");
    expect(text()).toContain("THE BOOKING FORM");
    for (const w of [...FAILED, ...WRONG_LINK]) expect(text()).not.toContain(w);
  });
});
