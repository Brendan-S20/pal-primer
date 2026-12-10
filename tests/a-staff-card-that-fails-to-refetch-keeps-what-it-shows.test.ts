import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Same class as #1397–#1400, staff side (src/components): a refetch that fails
 * (a return to the tab, a dead zone) keeps `data` and sets the error. A card
 * that branches on the error first swaps what the user was reading for its
 * could-not-load line, an empty state, or a flipped gate. The error branch is
 * only for a read that never answered: `isError && !data`. A first load that
 * fails still shows the same words as before.
 */

const root = resolve(__dirname, "..");
const read = (p: string) => readFileSync(resolve(root, "src/components", p), "utf8");

// [file, the branch that let an error win over data, the branch that keeps data]
const cases: Array<[string, string, string]> = [
  ["SetupDayEndPanel.tsx", "if (staffQ.isError) {", "if (staffQ.isError && !staffQ.data) {"],
  ["PlanGate.tsx", "if (q.isError || !q.data) return", "if (!q.data) return <>{children}</>;"],
  ["CommercialOnly.tsx", "if (q.isError || !q.data) return", "if (!q.data) return { enabled: true, known: true };"],
  ["CommercialOnly.tsx", "q.isError ? null : q.data?.serviceLines", "serviceLinesOrDefault(q.data?.serviceLines)"],
  ["RequestedStays.tsx", "if (q.isError)\n", "if (q.isError && !q.data)"],
  ["FranchiseLocationInvites.tsx", ") : q.isError ? (", ") : q.isError && !q.data ? ("],
  ["WeatherPopover.tsx", ") : query.isError ? (", ") : query.isError && !query.data ? ("],
  ["CalendarFeedCard.tsx", ") : q.error ? (", ") : q.error && !q.data ? ("],
  ["TextingReadinessCard.tsx", "q.error || !q.data", ") : !q.data ? ("],
  ["PortalChangeRequestQueue.tsx", "if (q.isError)\n", "if (q.isError && !q.data)"],
  ["ClientSearchPicker.tsx", ") : results.isError ? (", ") : results.isError && !results.data ? ("],
  ["SetupLinePrices.tsx", "if (vaccinesQ.error)\n", "if (vaccinesQ.error && !vaccinesQ.data)"],
  ["PaymentRouting.tsx", "if (q.error) {", "if (q.error && !data) {"],
  ["BusinessAdvisor.tsx", ") : metricsQ.isError ? (", ") : metricsQ.isError && !metricsQ.data ? ("],
  ["settings/BusinessDetailsCards.tsx", ") : q.isError ? (", ") : q.isError && !q.data ? ("],
  ["client-detail/PlanAtSetPriceDrawer.tsx", ") : price.isError ? (", ") : price.isError && !price.data ? ("],
  ["client-detail/BillingTab.tsx", ") : error || !data ? (", ") : !data ? ("],
  ["platform/TenantTextingCard.tsx", "if (q.isError)\n", "if (q.isError && !q.data)"],
  ["agreements/SignedAgreements.tsx", "if (q.isError) {", "if (q.isError && !q.data) {"],
  ["directory/DirectoryPhotosSettings.tsx", "{q.isError ? (", "{q.isError && !q.data ? ("],
  ["campaigns/CampaignEditor.tsx", "error={audienceQ.error as Error | null}", "error={audienceQ.data ? null : (audienceQ.error as Error | null)}"],
  ["AppSidebar.tsx", "failed: q.isError });", "failed: q.isError && !q.data });"],
];

describe("a staff card whose refetch fails keeps what it already shows", () => {
  for (const [file, bad, good] of cases) {
    it(`${file}: ${good.trim()}`, () => {
      const src = read(file);
      expect(src).not.toContain(bad);
      expect(src).toContain(good);
    });
  }
});
