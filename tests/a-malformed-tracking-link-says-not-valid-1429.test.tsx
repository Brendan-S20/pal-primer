// @vitest-environment happy-dom
//
// /track/abc said "This page could not be loaded" with a Try again that could
// never work, and its tab read "Couldn't load tracking" (#1429):
// getPublicTracking refuses a token that isn't a UUID before it reads
// anything, so the lookup failed every time. A token like that (a link cut
// short when it was copied, or mistyped) can never be a visit, so the page
// says the link isn't valid, at once, and asks nothing. A UUID token is looked
// up as before: unknown is "isn't valid", and a lookup that fails still says
// "could not be loaded".

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ token: "abc", getTracking: vi.fn() }));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opts: Record<string, unknown>) => ({
    options: opts,
    useParams: () => ({ token: h.token }),
  }),
}));
vi.mock("@tanstack/react-start", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-start")>()),
  useServerFn: (f: unknown) => f,
}));
vi.mock("@/lib/live-tracking.functions", () => ({
  getPublicTracking: (a: unknown) => h.getTracking(a),
}));

const { Route } = await import("@/routes/track.$token");
const TrackPage = (Route as unknown as { options: { component: () => ReactNode } }).options
  .component;

const GOOD = "3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

let root: Root | undefined;
let container: HTMLDivElement | undefined;

async function open(token: string, lookup: "missing" | "fails" = "missing") {
  h.token = token;
  h.getTracking.mockReset();
  // The server's own validator: a token that isn't a UUID throws, it does not answer.
  h.getTracking.mockImplementation(async ({ data }: { data: { token: string } }) => {
    if (!UUID.test(data.token)) throw new Error("Invalid input");
    if (lookup === "fails") throw new TypeError("Failed to fetch");
    return { found: false };
  });
  document.title = "";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient();
  await act(async () =>
    root!.render(createElement(QueryClientProvider, { client }, createElement(TrackPage))),
  );
  // react-query delivers its updates on a zero-delay timer, and the page's
  // own one retry of a failed lookup waits a second first.
  const until = Date.now() + 3_000;
  while (Date.now() < until && container.textContent?.includes("Loading"))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

describe("a tracking link whose token can't be a visit (#1429)", () => {
  for (const token of ["abc", GOOD.slice(0, -1), `${GOOD}x`]) {
    it(`says the link isn't valid and asks nothing (${token})`, async () => {
      await open(token);
      expect(container!.textContent).toContain("This tracking link isn't valid");
      expect(container!.textContent).not.toContain("could not be loaded");
      expect(document.title).toContain("Tracking link not valid");
      expect(h.getTracking).not.toHaveBeenCalled();
    });
  }
});

describe("a tracking link with a UUID token", () => {
  it("is looked up, and an unknown one isn't valid", async () => {
    await open(GOOD);
    expect(h.getTracking).toHaveBeenCalledWith({ data: { token: GOOD } });
    expect(container!.textContent).toContain("This tracking link isn't valid");
  });

  it("still says it could not be loaded when the lookup fails", async () => {
    await open(GOOD, "fails");
    expect(h.getTracking).toHaveBeenCalledTimes(2); // the page's own one retry
    expect(container!.textContent).toContain("This page could not be loaded");
    expect(container!.textContent).not.toContain("isn't valid");
    expect(document.title).toContain("Couldn't load tracking");
  });
});
