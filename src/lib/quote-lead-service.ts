// Which service a lead asked about, for pricing its quote (#1224). Reads only,
// through the caller's client, inside the caller's organization.
import type { QuoteLeadService } from "@/lib/quote-pricing";
import { runsPetWaste, serviceLinesOrDefault } from "@/lib/service-lines";
import { readRefused } from "@/lib/error-tag";

/** A lead we cannot place: nothing is priced and no yard price is offered. */
export const UNKNOWN_LEAD_SERVICE: QuoteLeadService = {
  name: null,
  price: null,
  yardPrices: false,
};

/**
 * null means "price it as a yard cleanup, as before": the lead asked for a
 * pet-waste service, or named none and the business runs pet waste (the
 * default the database gives a lead or plan with no service).
 */
export async function loadQuoteLeadService(
  db: any,
  orgId: string,
  serviceId: string | null | undefined,
  orgServiceLines: unknown,
): Promise<QuoteLeadService | null> {
  const yardPrices = runsPetWaste(serviceLinesOrDefault(orgServiceLines));
  if (!serviceId) return yardPrices ? null : UNKNOWN_LEAD_SERVICE;
  const { data, error } = await db
    .from("services")
    .select(
      "name, service_line, price_unit, base_price_cents, extra_pet_cents, default_duration_min, active",
    )
    .eq("id", serviceId)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (error) throw readRefused(error, "loadQuoteLeadService");
  if (!data) return { ...UNKNOWN_LEAD_SERVICE, yardPrices };
  if (data.service_line === "pet_waste") return null;
  return {
    name: data.name,
    // A service the business turned off is named, but its old price is not used.
    price: data.active
      ? {
          price_unit: data.price_unit,
          base_price_cents: data.base_price_cents,
          extra_pet_cents: data.extra_pet_cents ?? 0,
          default_duration_min: data.default_duration_min,
        }
      : null,
    yardPrices,
  };
}
