// `isPending` reaches a button a render after mutate(), so a double Enter or
// double tap inside that gap started the same create twice (a second client, a
// second collected payment, a second invite). useSingleFlight flips a ref in
// the same event; the create paths below fire through it.
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { useSingleFlight } from "@/lib/single-flight";

describe("useSingleFlight", () => {
  it("starts one request for two calls in the same tick, and again once it settles", () => {
    const calls: Array<{ vars: unknown; settle: () => void }> = [];
    const mutate = vi.fn((vars: unknown, opts: { onSettled: () => void }) => {
      calls.push({ vars, settle: opts.onSettled });
    });
    let fire!: (v: unknown) => void;
    const C = () => {
      fire = useSingleFlight(mutate);
      return null;
    };
    renderToStaticMarkup(createElement(C));
    fire("a");
    fire("a");
    expect(mutate).toHaveBeenCalledTimes(1);
    calls[0].settle();
    fire("b");
    expect(mutate).toHaveBeenCalledTimes(2);
  });
});

const read = (f: string) => readFileSync(`src/routes/_authenticated/${f}`, "utf8");
const wired: Array<[string, string[], string[]]> = [
  ["clients.new.tsx", ["fireCreate();", "fireLink("], ["mutation.mutate();", "linkMutation.mutate("]],
  ["waste-log.tsx", ["fireCreate({", "fireFacility("], ["createMut.mutate(", "facMut.mutate("]],
  ["settings.users.tsx", ["fireInvite()"], ["createMut.mutate()"]],
  ["settings.blackouts.tsx", ["fireAdd()"], ["addMut.mutate()"]],
  ["my-day.tsx", ["fireCollect(a)", "fireAddon()"], ["collect.mutate(a)", "addonMut.mutate()"]],
  ["settings.promotions.tsx", ["fireCreate()", "fireSave(form)", "fireRedeem()"], ["create.mutate()", "save.mutate(form)", "redeemM.mutate()"]],
  ["setup.tsx", ["fireInvite()"], ["inviteMut.mutate()"]],
  ["dna.tsx", ["fireCreate()"], ["create.mutate()"]],
];
describe("the create paths fire through useSingleFlight", () => {
  it.each(wired)("%s", (file, uses, bare) => {
    const src = read(file);
    expect(src).toContain("useSingleFlight");
    for (const u of uses) expect(src).toContain(u);
    for (const b of bare) expect(src).not.toContain(b);
  });
});
