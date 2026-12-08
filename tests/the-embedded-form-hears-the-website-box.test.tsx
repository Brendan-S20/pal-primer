// @vitest-environment jsdom
// The embedded form takes the website's text-consent message from its parent
// window only, including one sent before React was listening.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { HOST_CONSENT_BUFFER_SCRIPT, useHostSmsConsent } from "@/lib/use-host-sms-consent";
import type { HostSmsConsent } from "@/lib/host-sms-consent";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const ORIGIN = "https://www.example-scoopers.test";
const data = (consent: boolean) => ({
  type: "houndstack:sms-consent",
  consent,
  at: "2026-12-01T15:04:05.000Z",
  text: "Yes, text me about my quote.",
  page: `${ORIGIN}/`,
});
const parentWindow = {} as Window;
const send = (consent: boolean, source: unknown = parentWindow) => {
  const event = new MessageEvent("message", { data: data(consent), origin: ORIGIN });
  Object.defineProperty(event, "source", { value: source });
  window.dispatchEvent(event);
};
const frame = (parent: unknown) =>
  Object.defineProperty(window, "parent", { configurable: true, value: parent });

let seen: HostSmsConsent | null = null;
function Probe({ embedded }: { embedded: boolean }) {
  seen = useHostSmsConsent(embedded);
  return null;
}
function mount(embedded: boolean) {
  const root = createRoot(document.createElement("div"));
  act(() => root.render(createElement(Probe, { embedded })));
  return () => act(() => root.unmount());
}

afterEach(() => {
  seen = null;
  delete (window as any).__hsHostSmsConsent;
  frame(window);
});

describe("useHostSmsConsent", () => {
  it("keeps the latest answer from the parent, with its origin", () => {
    frame(parentWindow);
    const done = mount(true);
    expect(seen).toBeNull();
    act(() => send(true));
    expect(seen).toMatchObject({ consent: true, origin: ORIGIN });
    act(() => send(false));
    expect(seen?.consent).toBe(false);
    done();
  });

  it("ignores any window that is not the parent", () => {
    frame(parentWindow);
    const done = mount(true);
    act(() => send(true, {}));
    act(() => send(true, window));
    expect(seen).toBeNull();
    done();
  });

  it("listens only when embedded, and only when framed", () => {
    frame(parentWindow);
    const notEmbedded = mount(false);
    act(() => send(true));
    expect(seen).toBeNull();
    notEmbedded();
    frame(window);
    const notFramed = mount(true);
    act(() => send(true, window));
    expect(seen).toBeNull();
    notFramed();
  });

  it("picks up an answer sent before React was listening", () => {
    frame(parentWindow);
    new Function(HOST_CONSENT_BUFFER_SCRIPT)();
    send(true, {});
    send(true);
    const done = mount(true);
    expect(seen).toMatchObject({ consent: true, origin: ORIGIN });
    done();
  });
});
