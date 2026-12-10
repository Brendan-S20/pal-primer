// A background refetch that fails leaves react-query with `data` AND
// `isError`. These office and field pages checked the error first, so a
// dropped connection replaced a list or document already on screen with the
// "couldn't load" card. The error branch now applies only when nothing is held
// (`isError && !data`); a first-load failure behaves as before.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (f: string) => readFileSync(`src/routes/_authenticated/${f}`, "utf8");

const guarded: Array<[string, string]> = [
  ["campaigns.$campaignId.tsx", ") : q.isError && !q.data ? ("],
  ["campaigns.index.tsx", ") : q.isError && !q.data ? ("],
  ["campaigns.new.tsx", ") : q.isError && !q.data ? ("],
  ["disputes.tsx", ") : q.error && !q.data ? ("],
  ["payments.tsx", ") : q.isError && !q.data ? ("],
  ["quotes.index.tsx", ") : q.isError && !q.data ? ("],
  ["review.tsx", ") : q.isError && !q.data ? ("],
  ["quotes.$quoteId.tsx", "if (!q.data) {"],
  ["imports.$batchId.tsx", "if ((isError && !data) || !data?.batch) {"],
  ["settings.billing.tsx", "if (q.error && !q.data) return"],
  ["tax-reports.tsx", ") : report.error && !report.data ? ("],
  ["quotes.new.tsx", "fromLead && leadQ.isError && !leadQ.data) {"],
];

describe("an office page that fails to refetch keeps what it shows", () => {
  it.each(guarded)("%s checks for held data before the error", (file, needle) => {
    expect(read(file)).toContain(needle);
  });

  it("no page puts a bare error branch ahead of its data again", () => {
    const bare = [
      ["campaigns.index.tsx", ") : q.isError ? ("],
      ["campaigns.new.tsx", ") : q.isError ? ("],
      ["quotes.index.tsx", ") : q.isError ? ("],
      ["review.tsx", ") : q.isError ? ("],
      ["disputes.tsx", ") : q.error ? ("],
      ["quotes.$quoteId.tsx", "if (q.isError || !q.data)"],
      ["imports.$batchId.tsx", "if (isError || !data?.batch)"],
      ["settings.billing.tsx", "if (q.error) return"],
      ["tax-reports.tsx", ") : report.error ? ("],
    ];
    for (const [f, s] of bare) expect(read(f), f).not.toContain(s);
  });
});
