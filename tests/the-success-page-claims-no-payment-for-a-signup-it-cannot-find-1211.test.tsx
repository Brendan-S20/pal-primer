/* eslint-disable @typescript-eslint/no-explicit-any -- module mocks stand in for router, query and server-fn types */
// /signup/success claims no payment for a signup it cannot find (#1211).
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  sr: undefined as string | undefined,
  data: undefined as unknown,
  query: {} as any,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: any) => ({ options, useSearch: () => ({ sr: state.sr }) }),
  Link: () => null,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: any) => f }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: any) => {
    state.query = options;
    return { data: state.data };
  },
}));
vi.mock("@/lib/signup.functions", () => ({ getSignupStatus: vi.fn() }));

import { Route } from "@/routes/signup.success";

const options = (Route as any).options;
const ID = "3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d";

function render(sr: string | undefined, data: unknown) {
  vi.stubGlobal("React", React);
  state.sr = sr;
  state.data = data;
  return renderToStaticMarkup(createElement(options.component));
}

describe("a success link that matches no signup", () => {
  it.each([
    ["has no id", undefined, undefined],
    ["has an id the server doesn't know", ID, null],
  ])("claims no payment when it %s", (_, sr, data) => {
    const html = render(sr, data);
    expect(html).toContain("We couldn&#x27;t find this signup");
    expect(html).not.toContain("Payment received");
    expect(html).not.toContain("Setting up your account");
  });

  it("treats a damaged id as no id, instead of throwing", () => {
    expect(options.validateSearch({ sr: "abc" })).toEqual({ sr: undefined });
    expect(options.validateSearch({ sr: 7 })).toEqual({ sr: undefined });
    expect(options.validateSearch({ sr: ID })).toEqual({ sr: ID });
  });

  it("stops asking once the server says there is no such signup", () => {
    render(ID, null);
    expect(state.query.refetchInterval({ state: { data: null } })).toBe(false);
    expect(state.query.refetchInterval({ state: { data: undefined } })).toBe(2000);
  });
});

describe("a real signup is shown as before", () => {
  it.each([
    ["while it is still loading", undefined],
    ["while it is being set up", { status: "pending", name: "Sam Lee" }],
    ["once it is set up", { status: "provisioned", name: "Sam Lee" }],
  ])("%s", (_, data) => {
    const html = render(ID, data);
    expect(html).toContain("Payment received");
    expect(html).not.toContain("couldn&#x27;t find this signup");
  });
});
