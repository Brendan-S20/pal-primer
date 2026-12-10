/* eslint-disable @typescript-eslint/no-explicit-any -- module mocks stand in for query, server-fn and dialog types */
// Two reads that failed without the shared "Couldn't load …" and Retry:
// - Settlement statements printed the server's text ("PGRST301: JWT expired")
//   on a franchise bill.
// - The franchise's deductions and repayments list (FranchiseAdjustmentTrail)
//   did the same on /franchise and /settings/franchise.
// - A pet's vaccine status, when its read failed, left the Vaccines dialog with
//   no status and no way to ask again.
import React, { createElement } from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const SERVER_TEXT = "PGRST301: JWT expired";

vi.mock("@tanstack/react-start", () => ({
  useServerFn: (f: any) => f,
  createServerFn: () => {
    const b: any = { middleware: () => b, inputValidator: () => b, handler: () => vi.fn() };
    return b;
  },
  createMiddleware: () => ({ server: () => ({}) }),
  createServerOnlyFn: (f: any) => f,
  createIsomorphicFn: () => ({ server: () => ({ client: (f: any) => f }) }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useQuery: ({ queryKey }: any) =>
    queryKey[0] === "pet-vaccine-status"
      ? {
          isLoading: false,
          isError: true,
          isFetching: false,
          data: undefined,
          error: new Error(SERVER_TEXT),
          refetch: vi.fn(),
        }
      : {
          isLoading: false,
          isError: false,
          isFetching: false,
          data: [],
          error: null,
          refetch: vi.fn(),
        },
}));
vi.mock("@/components/CommercialOnly", () => ({
  useServiceLines: () => ({ lines: ["mobile_grooming"] }),
}));
// Render the dialog's body as if it were open, which is where the status lives.
vi.mock("@/components/ui/dialog", () => {
  const Pass = ({ children }: any) => createElement("div", null, children);
  return {
    Dialog: Pass,
    DialogContent: Pass,
    DialogHeader: Pass,
    DialogTitle: Pass,
    DialogDescription: Pass,
  };
});
vi.mock("@/components/VaccineUploadForm", () => ({ VaccineUploadForm: () => null }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));

describe("settlement statements whose read failed", () => {
  it("say Couldn't load settlement statements, with Retry, not the server text", async () => {
    vi.stubGlobal("React", React);
    const { FranchiseSettlementStatements } =
      await import("@/components/FranchiseSettlementStatements");
    const html = renderToStaticMarkup(
      createElement(FranchiseSettlementStatements as any, {
        rows: [],
        audience: "location",
        isLoading: false,
        // What both callers passed before: the server's message.
        error: SERVER_TEXT,
        failed: true,
        onRetry: () => {},
      }),
    );
    expect(html).toContain("Couldn&#x27;t load settlement statements.");
    expect(html).toContain("Retry");
    expect(html).not.toContain(SERVER_TEXT);
  });

  it.each([
    "src/routes/_authenticated/franchise.tsx",
    "src/routes/_authenticated/settings.franchise.tsx",
  ])("%s does not hand the statements the server's message", (file) => {
    const src = readFileSync(file, "utf8");
    const call = src.slice(src.indexOf("<FranchiseSettlementStatements"));
    const props = call.slice(0, call.indexOf("/>"));
    expect(props).not.toMatch(/\.message/);
    expect(props).toMatch(/onRetry=/);
  });
});

describe("deductions and repayments whose read failed", () => {
  it("say Couldn't load deductions and repayments, with Retry, not the server text", async () => {
    vi.stubGlobal("React", React);
    const { FranchiseAdjustmentTrail } = await import("@/components/FranchiseAdjustmentTrail");
    for (const audience of ["franchise", "location"] as const) {
      const html = renderToStaticMarkup(
        createElement(FranchiseAdjustmentTrail as any, {
          rows: [],
          audience,
          isLoading: false,
          // What both callers passed before: the server's message.
          error: SERVER_TEXT,
          failed: true,
          onRetry: () => {},
        }),
      );
      expect(html).toContain("Couldn&#x27;t load deductions and repayments.");
      expect(html).toContain("Retry");
      expect(html).not.toContain(SERVER_TEXT);
      // A failed read is not "nothing settled yet".
      expect(html).not.toContain("No refunds or chargebacks have been settled");
    }
  });

  it.each([
    "src/routes/_authenticated/franchise.tsx",
    "src/routes/_authenticated/settings.franchise.tsx",
  ])("%s does not hand the deductions list the server's message", (file) => {
    const src = readFileSync(file, "utf8");
    const call = src.slice(src.indexOf("<FranchiseAdjustmentTrail"));
    const props = call.slice(0, call.indexOf("/>"));
    expect(props).not.toMatch(/\.message/);
    expect(props).toMatch(/onRetry=/);
  });
});

describe("a pet's vaccine status whose read failed", () => {
  it("says Couldn't load vaccine status, with Retry, in the Vaccines dialog", async () => {
    vi.stubGlobal("React", React);
    const { PetVaccines } = await import("@/components/client-detail/PetVaccines");
    const html = renderToStaticMarkup(createElement(PetVaccines, { dogId: "d1", name: "Rex" }));
    expect(html).toContain("Couldn&#x27;t load vaccine status.");
    expect(html).toContain("Retry");
    expect(html).not.toContain(SERVER_TEXT);
  });
});
