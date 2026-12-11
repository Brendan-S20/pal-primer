// While Setup step 2 is still reading prices, First cleanup has no value yet.
// It must not say "Choose one" then: the choice starts on Off once loaded and
// Save is disabled until then (#1152).
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SetupFirstCleanupChoice } from "@/components/SetupFirstCleanupChoice";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

const render = (props: { value: "off" | "flat" | null; loading?: boolean }) =>
  renderToStaticMarkup(
    <SetupFirstCleanupChoice
      tiered={false}
      onChange={() => undefined}
      price=""
      onPriceChange={() => undefined}
      {...props}
    />,
  );

describe("SetupFirstCleanupChoice while prices load", () => {
  it("does not ask to choose while loading", () => {
    expect(render({ value: null, loading: true })).not.toContain("Choose one");
  });
  it("still asks when loaded with nothing chosen", () => {
    expect(render({ value: null })).toContain("Choose one");
  });
  it("shows no hint once a value is set", () => {
    expect(render({ value: "off" })).not.toContain("Choose one");
  });
});
