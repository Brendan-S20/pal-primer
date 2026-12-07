// A quote started from nothing.
//
// Owner, 2026-10-01: "we need to make the walkthrough for that more friendly;
// I feel like at this moment, there's too many forms, for example; quotes, I'm
// not sure why zone pricing or base pricing isn't already pre-inputted or have
// them available as an option."
//
// The quote editor opened on two blank lines and a price box, for a business
// that had already told the app what it charges -- per zone on the Zones page,
// and as a company-wide standard price in Settings. This file turns what the
// app knows about the person being quoted into the recurring service line the
// owner would otherwise type, and lists every price the owner has set so one
// can be picked instead of typed. Pure: the caller loads the zones, the
// standard price and the subject, and passes them in.
//
// The rules, in order:
//   1. The zone is the one that ACTUALLY applies. For a client's property that
//      is `properties.zone_id` -- the matcher's answer, or the owner's override
//      of it (properties.functions.ts: "zone_id is what actually applies").
//      With no stored zone (a lead, a property never matched), matchZone() in
//      zone-match.ts decides, from the ZIP and the point we have.
//   2. A zone with no price of the account's kind is not a price. A residential
//      zone with a $0 base, or a commercial account in a zone with no
//      commercial rates, falls through to the standard price.
//   3. No zone, or no priced zone: the standard price (Settings > Preferences),
//      when one is set. Residential only, as everywhere else it is shown.
//   4. Nothing set at all: no prefill. The line stays blank and says why.
//
// Rules 1-4 price a yard cleanup. A lead that asked for anything else is
// priced from that service's own price and unit, or not at all (#1224): a
// walk is never started from a zone or the standard yard price.
//
// Every price is per visit, after the org's frequency multiplier, which is
// what a quote's "per visit" line means and what the new-client wizard stores.
// The multiplier is the PER-VISIT one from frequency-multipliers.ts: twice
// weekly's 1.8 is a week's total, so each of its two visits is x0.9 (#572).

import {
  computeCommercialZonePrice,
  zoneHasCommercialPricing,
  type CommercialZonePricingFields,
  type ZonePricingFields,
} from "./pricing";
import { matchZone, type ZoneMatchFields } from "./zone-match";
import { petWasteZoneVisitPrice } from "./standard-price";
import {
  VISITS_PER_CYCLE,
  cycleMultiplier,
  formatMultiplier,
  perVisitMultiplier,
} from "./frequency-multipliers";
import { servicePriceCents, type ServiceDraft } from "./services";

export interface QuotePricingZone
  extends ZoneMatchFields, Partial<ZonePricingFields>, Partial<CommercialZonePricingFields> {
  id: string;
  name: string;
}

export interface QuoteStandardPricing {
  basePriceCents: number | null;
  perDogAddlCents: number | null;
  frequencyMultipliers: Record<string, number>;
}

/** What the app knows about the person being quoted. Every field optional. */
export interface QuoteSubject {
  /** The zone stored on their property, override included. */
  zoneId?: string | null;
  postalCode?: string | null;
  point?: { lat: number; lng: number } | null;
  accountType?: "residential" | "commercial" | null;
  dogCount?: number | null;
  /** Total units, for a commercial property. */
  unitCount?: number | null;
  boundaryAreaSqm?: number | null;
  frequency?: string | null;
  /** Set only for a quote from a lead that is not a yard cleanup (#1224). */
  leadService?: QuoteLeadService | null;
}

export interface QuoteLeadService {
  /** null when the lead named no service the business could be matched to. */
  name: string | null;
  /** That service's own price columns, or null when it must not be priced. */
  price: Pick<
    ServiceDraft,
    "price_unit" | "base_price_cents" | "extra_pet_cents" | "default_duration_min"
  > | null;
  /** Whether the business runs yard cleanup, so the picker may list its prices. */
  yardPrices: boolean;
}

/** The plan a client is already on, for saying when a quote's price is not
 *  what they pay now (#429). */
export interface QuoteCurrentPlan {
  /** Per visit, as saved on the plan. */
  priceCents: number;
  frequency: string | null;
  dogCount: number | null;
}

/** The frequencies a quote line can be priced at, in the wizard's spelling. */
export const QUOTE_FREQUENCIES = ["weekly", "biweekly", "twice_weekly", "monthly"] as const;
export type QuoteFrequency = (typeof QUOTE_FREQUENCIES)[number];

const VISIT_WORDS: Record<QuoteFrequency, string> = {
  weekly: "Weekly visit",
  biweekly: "Every-2-weeks visit",
  twice_weekly: "Twice-weekly visit",
  monthly: "Monthly visit",
};

export function quoteFrequency(raw: string | null | undefined): QuoteFrequency {
  return (QUOTE_FREQUENCIES as readonly string[]).includes(raw ?? "")
    ? (raw as QuoteFrequency)
    : "weekly";
}

export interface PricingChoice {
  /** "zone:<id>", "standard" or "service". */
  id: string;
  source: "zone" | "standard" | "service";
  zoneId: string | null;
  /** "Central Austin" or "Standard pricing", for a picker. */
  label: string;
  /** The sentence shown under a prefilled line. */
  note: string;
  /** Per visit, after the frequency multiplier. */
  priceCents: number;
  /** The line it becomes. */
  description: string;
  /** How the number was reached, in words, so it can be checked. */
  breakdown: string;
  /** false for a per-night price, which is not "per visit". Default true. */
  recurring?: boolean;
}

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** A pricing note as one sentence. One zone note already ends in a full stop
 *  (the unmeasured-yard one), and the editor adding another printed
 *  "charge.." (#433). */
export function asSentence(note: string): string {
  const s = note.trim();
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

/** ", x0.9 for twice-weekly visits (1.8x a weekly visit, per week)", or "" at x1. */
function multiplierNote(
  standard: QuoteStandardPricing | null,
  frequency: QuoteFrequency,
  perVisit: number,
): string {
  if (perVisit === 1) return "";
  const note = `, x${formatMultiplier(perVisit)} for ${VISIT_WORDS[frequency].toLowerCase()}s`;
  if (VISITS_PER_CYCLE[frequency] === 1) return note;
  const week = cycleMultiplier(standard?.frequencyMultipliers, frequency);
  return `${note} (${formatMultiplier(week)}x a weekly visit, per week)`;
}

function dogsWord(n: number) {
  return `${n} ${n === 1 ? "dog" : "dogs"}`;
}

function zoneIsPricedFor(zone: QuotePricingZone, kind: "residential" | "commercial"): boolean {
  if (kind === "commercial") return zoneHasCommercialPricing(zone as CommercialZonePricingFields);
  const mode = zone.pricing_mode ?? "flat";
  return (
    (zone.base_price_cents ?? 0) > 0 ||
    (mode === "per_sqft" && Number(zone.price_per_sqft_cents ?? 0) > 0) ||
    (mode === "per_acre" && (zone.price_per_acre_cents ?? 0) > 0)
  );
}

/** One zone's price for this subject, or null when the zone has none for the
 *  account's kind. */
export function zoneChoice(
  zone: QuotePricingZone,
  subject: QuoteSubject,
  standard: QuoteStandardPricing | null,
): PricingChoice | null {
  const kind = subject.accountType === "commercial" ? "commercial" : "residential";
  if (!zoneIsPricedFor(zone, kind)) return null;
  const frequency = quoteFrequency(subject.frequency);
  const mult = perVisitMultiplier(standard?.frequencyMultipliers, frequency);
  const multNote = multiplierNote(standard, frequency, mult);

  if (kind === "commercial") {
    const units = Math.max(1, Math.round(subject.unitCount ?? 1));
    const r = computeCommercialZonePrice(zone as CommercialZonePricingFields, {
      unitCount: units,
      boundaryAreaSqm: subject.boundaryAreaSqm ?? null,
      multiplier: mult,
    });
    return {
      id: `zone:${zone.id}`,
      source: "zone",
      zoneId: zone.id,
      label: zone.name,
      note: `Priced from ${zone.name}`,
      priceCents: r.recurringCents,
      description: `${VISIT_WORDS[frequency]}, ${units} ${units === 1 ? "unit" : "units"}`,
      breakdown:
        `${money(r.baseCents)} base + ${money(r.unitCents)} for ${units} ${units === 1 ? "unit" : "units"}` +
        (r.acreageCents ? ` + ${money(r.acreageCents)} grounds` : "") +
        multNote,
    };
  }

  const dogs = Math.max(1, Math.min(20, Math.round(subject.dogCount ?? 1)));
  // The one residential zone price (#860 review), shared with the wizard and
  // the plan form: the zone's override, else the standard price, plus the
  // zone's area charge. An area-priced zone with no override used to be
  // quoted here at $0 base + area.
  const r = petWasteZoneVisitPrice(
    standard
      ? { base_price_cents: standard.basePriceCents, extra_pet_cents: standard.perDogAddlCents }
      : null,
    zone,
    { dogCount: dogs, boundaryAreaSqm: subject.boundaryAreaSqm ?? null, multiplier: mult },
  );
  if (!r) return null;
  const areaPriced = (zone.pricing_mode ?? "flat") !== "flat";
  const extra = Math.max(0, dogs - 1) * r.perDogCents;
  const area = r.areaCents;
  return {
    id: `zone:${zone.id}`,
    source: "zone",
    zoneId: zone.id,
    label: zone.name,
    note:
      areaPriced && !subject.boundaryAreaSqm
        ? `Priced from ${zone.name}. The yard is not measured yet, so this is the base price without the area charge.`
        : `Priced from ${zone.name}`,
    priceCents: r.recurringCents,
    description: `${VISIT_WORDS[frequency]}, ${dogsWord(dogs)}`,
    breakdown:
      `${money(r.baseCents)} ${r.source === "standard" ? "standard price" : "base"}` +
      (area > 0
        ? ` + ${money(area)} yard size${r.areaCapped ? " (at the zone's maximum)" : ""}`
        : "") +
      (extra > 0 ? ` + ${money(extra)} for ${dogsWord(dogs - 1)} more` : "") +
      multNote,
  };
}

/** The standard price for this subject, or null when none is set or the
 *  account is commercial (standard pricing is per-dog residential math). */
export function standardChoice(
  subject: QuoteSubject,
  standard: QuoteStandardPricing | null,
): PricingChoice | null {
  if (!standard || standard.basePriceCents == null) return null;
  if (subject.accountType === "commercial") return null;
  const frequency = quoteFrequency(subject.frequency);
  const mult = perVisitMultiplier(standard.frequencyMultipliers, frequency);
  const dogs = Math.max(1, Math.min(20, Math.round(subject.dogCount ?? 1)));
  const extra = Math.max(0, dogs - 1) * (standard.perDogAddlCents ?? 0);
  return {
    id: "standard",
    source: "standard",
    zoneId: null,
    label: "Standard pricing",
    note: "Priced from your standard pricing",
    priceCents: Math.round((standard.basePriceCents + extra) * mult),
    description: `${VISIT_WORDS[frequency]}, ${dogsWord(dogs)}`,
    breakdown:
      `${money(standard.basePriceCents)} base` +
      (extra > 0 ? ` + ${money(extra)} for ${dogsWord(dogs - 1)} more` : "") +
      multiplierNote(standard, frequency, mult),
  };
}

/** The zone that applies to this subject, by the rules at the top. */
export function zoneForSubject<Z extends QuotePricingZone>(
  zones: Z[],
  subject: QuoteSubject,
): Z | null {
  if (subject.zoneId) {
    const stored = zones.find((z) => z.id === subject.zoneId);
    if (stored) return stored;
  }
  if (!subject.postalCode && !subject.point) return null;
  return matchZone(zones, {
    postalCode: subject.postalCode ?? null,
    point: subject.point ?? null,
    accountType: subject.accountType ?? null,
  });
}

/** The lead's own service at its own price, or null when it has none. */
export function leadServiceChoice(subject: QuoteSubject): PricingChoice | null {
  const service = subject.leadService;
  if (!service?.name || !service.price) return null;
  const dogs = Math.max(1, Math.min(20, Math.round(subject.dogCount ?? 1)));
  const priceCents = servicePriceCents(service.price, { pets: dogs });
  if (priceCents == null || priceCents <= 0) return null;
  const { price_unit: unit, base_price_cents, extra_pet_cents } = service.price;
  const night = unit === "night";
  const extra = (dogs - 1) * extra_pet_cents;
  return {
    id: "service",
    source: "service",
    zoneId: null,
    label: service.name,
    note: `Priced from your ${service.name} price`,
    priceCents,
    description: night ? `${service.name}, per night` : service.name,
    breakdown:
      `${money(base_price_cents ?? 0)} per ${unit}` +
      (extra > 0 ? ` + ${money(extra)} for ${dogsWord(dogs - 1)} more` : "") +
      (unit === "hour" ? `, for ${service.price.default_duration_min} minutes` : "") +
      (night ? ". Set Qty to the number of nights" : ""),
    recurring: !night,
  };
}

/** Why a non-yard lead's line was left blank, or null when it was priced. */
export function leadServiceBlankNote(subject: QuoteSubject | null): string | null {
  if (!subject?.leadService || leadServiceChoice(subject)) return null;
  const { name } = subject.leadService;
  return name
    ? `No price was filled in: ${name} has no price to use. Type one, or set it in Settings → Services.`
    : "No price was filled in: this lead's service is not known. Type the price for what they asked for.";
}

/**
 * The price to start the quote's service line from, or null when the app has
 * no price to offer. A non-yard lead gets its own service's price or nothing.
 * Otherwise the matched zone when it has a price for this account's kind, else
 * the standard price.
 */
export function suggestedServicePrice(
  zones: QuotePricingZone[],
  standard: QuoteStandardPricing | null,
  subject: QuoteSubject,
): PricingChoice | null {
  if (subject.leadService) return leadServiceChoice(subject);
  const zone = zoneForSubject(zones, subject);
  const fromZone = zone ? zoneChoice(zone, subject, standard) : null;
  return fromZone ?? standardChoice(subject, standard);
}

/** Every price the owner has set, for the "Add service from pricing" picker.
 *  For a non-yard lead its service comes first, and yard prices follow only
 *  when the business runs yard cleanup, each saying what it is. */
export function pricingChoices(
  zones: QuotePricingZone[],
  standard: QuoteStandardPricing | null,
  subject: QuoteSubject,
): PricingChoice[] {
  if (!subject.leadService) return yardChoices(zones, standard, subject);
  const own = leadServiceChoice(subject);
  const yard = subject.leadService.yardPrices ? yardChoices(zones, standard, subject) : [];
  return [
    ...(own ? [own] : []),
    ...yard.map((c) => ({ ...c, label: `${c.label} (yard cleanup)` })),
  ];
}

/** The yard cleanup prices: the matched zone first, then the standard price, then the other zones by
 *  name. Zones with no price of the account's kind are left out. */
function yardChoices(
  zones: QuotePricingZone[],
  standard: QuoteStandardPricing | null,
  subject: QuoteSubject,
): PricingChoice[] {
  const matched = zoneForSubject(zones, subject);
  const out: PricingChoice[] = [];
  const first = matched ? zoneChoice(matched, subject, standard) : null;
  if (first) out.push(first);
  const std = standardChoice(subject, standard);
  if (std) out.push(std);
  for (const z of [...zones].sort((a, b) => a.name.localeCompare(b.name))) {
    if (matched && z.id === matched.id) continue;
    // A zone that is turned off (#449) is not offered for a new price. The
    // stored zone above still prices its own client.
    if (z.enabled === false) continue;
    const c = zoneChoice(z, subject, standard);
    if (c) out.push(c);
  }
  return out;
}

/** A choice as the editor's line strings, which its own parsers read back. */
export function choiceToLine(choice: PricingChoice): {
  description: string;
  quantity: string;
  price: string;
  recurring: boolean;
} {
  return {
    description: choice.description,
    quantity: "1",
    price: (choice.priceCents / 100).toFixed(2),
    recurring: choice.recurring ?? true,
  };
}

/**
 * When a client's current plan bills a different per-visit price from the
 * one the pricing rules give a quote line, the sentence that says so, or null
 * when they agree or there is no plan. A plan keeps the price it was saved
 * with (typed, imported, or set before the zone changed), so the two can
 * differ for good reasons; what must not happen is a $51.00 line beside a
 * $34.00 plan with nothing on screen saying why (#429).
 */
export function currentPlanNote(
  plan: QuoteCurrentPlan | null | undefined,
  linePriceCents: number | null,
): string | null {
  if (!plan || linePriceCents == null || plan.priceCents <= 0) return null;
  if (plan.priceCents === linePriceCents) return null;
  const known = (QUOTE_FREQUENCIES as readonly string[]).includes(plan.frequency ?? "");
  const parts = [
    known ? VISIT_WORDS[plan.frequency as QuoteFrequency].toLowerCase() : null,
    plan.dogCount != null && plan.dogCount > 0 ? dogsWord(plan.dogCount) : null,
  ].filter(Boolean);
  const what = parts.length ? ` (${parts.join(", ")})` : "";
  return (
    `Their current plan bills ${money(plan.priceCents)} per visit${what}. ` +
    `Your pricing rules give ${money(linePriceCents)}, so the quote is ` +
    `${linePriceCents > plan.priceCents ? "higher" : "lower"} than what they pay now. ` +
    `The plan keeps its own price until it is changed.`
  );
}
