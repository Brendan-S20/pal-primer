// What the quote editor needs to price a service line without being told:
// the org's zones with their rates, its standard price, and what the app
// already knows about the person being quoted. The arithmetic and the rules
// for which price applies live in src/lib/quote-pricing.ts; this only reads.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requirePermission } from "@/lib/authz.server";
import { propertyDogTally } from "@/lib/pets";
import type {
  QuoteCurrentPlan,
  QuotePricingZone,
  QuoteStandardPricing,
  QuoteSubject,
} from "@/lib/quote-pricing";
import { readRefused } from "@/lib/error-tag";

const ZONE_COLUMNS =
  "id, name, priority, postal_prefix, zip_codes, account_type, geo_match_mode, boundary, center_latitude, center_longitude, radius_meters, drive_time_minutes, base_price_cents, per_dog_addl_cents, pricing_mode, price_per_sqft_cents, price_per_acre_cents, area_min_charge_cents, area_max_charge_cents, commercial_base_cents, commercial_per_unit_cents, commercial_per_acre_cents, commercial_per_station_cents, enabled";

export const getQuotePricing = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        clientId: z.string().uuid().nullable().optional(),
        leadId: z.string().uuid().nullable().optional(),
      })
      .parse(d ?? {}),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    // The same permission as writing the quote this prices.
    const { orgId } = await requirePermission(supabase, userId, "manage_client_billing");

    const [zonesRes, orgRes] = await Promise.all([
      (supabase as any)
        .from("zones")
        .select(ZONE_COLUMNS)
        .eq("organization_id", orgId)
        .order("name"),
      supabase
        .from("organizations")
        .select("frequency_multipliers, one_off_price_cents, service_lines")
        .eq("id", orgId)
        .single(),
    ]);
    if (zonesRes.error) throw readRefused(zonesRes.error, "getQuotePricing");
    if (orgRes.error) throw readRefused(orgRes.error, "getQuotePricing");

    // #860: the standard price is the default pet-waste service's (Settings →
    // Services), the one setting every plan and quote reads. A zone with no
    // price of its own is not "priced" (quote-pricing.ts zoneIsPricedFor), so
    // the quote falls through to this.
    const { loadPetWasteStandard } = await import("@/lib/standard-price");
    const std = await loadPetWasteStandard(supabase, orgId);
    const standard: QuoteStandardPricing = {
      basePriceCents: std?.base_price_cents ?? null,
      perDogAddlCents: std?.base_price_cents == null ? null : (std.extra_pet_cents ?? 0),
      frequencyMultipliers: (orgRes.data.frequency_multipliers ?? {}) as Record<string, number>,
    };

    let subject: QuoteSubject | null = null;
    let subjectLabel: string | null = null;
    let currentPlan: QuoteCurrentPlan | null = null;

    if (data.clientId) {
      const { data: client, error } = await (supabase as any)
        .from("clients")
        .select("id, account_type")
        .eq("id", data.clientId)
        .eq("organization_id", orgId)
        .maybeSingle();
      if (error) throw readRefused(error, "getQuotePricing");
      if (client) {
        // The first property still in use. A client with several is quoted
        // from the oldest; the picker lists every zone for the rest.
        const { data: props, error: pErr } = await (supabase as any)
          .from("properties")
          .select(
            "id, street, postal_code, latitude, longitude, zone_id, boundary_area_sqm, account_type, has_units, total_units",
          )
          .eq("client_id", client.id)
          .eq("organization_id", orgId)
          .is("archived_at", null)
          .order("created_at", { ascending: true })
          .limit(1);
        if (pErr) throw readRefused(pErr, "getQuotePricing");
        const p = (props ?? [])[0] ?? null;
        let dogRecords = 0;
        if (p) {
          const { count } = await (supabase as any)
            .from("dogs")
            .select("id", { count: "exact", head: true })
            .eq("property_id", p.id)
            .eq("active", true)
            .eq("species", "dog");
          dogRecords = count ?? 0;
        }
        // A client already on a plan is most often quoted for a change to it,
        // so the plan's frequency is the better guess than weekly.
        const { data: subs } = await (supabase as any)
          .from("subscriptions")
          .select("property_id, account_type, frequency, dog_count, price_cents, stay_id")
          .eq("client_id", client.id)
          .eq("organization_id", orgId)
          .eq("status", "active")
          .order("created_at", { ascending: true });
        const active = ((subs ?? []) as any[]).filter((x) => !x.stay_id);
        // The plan on the property being quoted, else the client's oldest.
        const sub = (p && active.find((x) => x.property_id === p.id)) ?? active[0] ?? null;
        const frequency: string | null = sub?.frequency ?? null;
        // The same count as the Clients list, the client record and My Day
        // (propertyDogTally, #429): the dog records, else what the plan bills.
        const dogCount =
          propertyDogTally(
            dogRecords,
            active
              .filter((x) => x.account_type === "residential" && (!p || x.property_id === p.id))
              .map((x) => x.dog_count),
          ).count || null;
        if (sub && typeof sub.price_cents === "number") {
          currentPlan = {
            priceCents: sub.price_cents,
            frequency: sub.frequency ?? null,
            dogCount: sub.account_type === "residential" ? (sub.dog_count ?? null) : null,
          };
        }

        const acct = (p?.account_type ??
          client.account_type ??
          null) as QuoteSubject["accountType"];
        subject = {
          zoneId: p?.zone_id ?? null,
          postalCode: p?.postal_code ?? null,
          point:
            p?.latitude != null && p?.longitude != null
              ? { lat: Number(p.latitude), lng: Number(p.longitude) }
              : null,
          accountType: acct,
          dogCount,
          unitCount: p?.has_units && p?.total_units != null ? Number(p.total_units) : null,
          boundaryAreaSqm: p?.boundary_area_sqm != null ? Number(p.boundary_area_sqm) : null,
          frequency,
        };
        subjectLabel = p?.street || p?.postal_code || null;
      }
    }

    // The lead, for a quote started from one: also when it is quoted as the
    // existing client with its email, whose property says nothing about which
    // service was asked for (#1224).
    if (data.leadId && (!data.clientId || subject)) {
      // A lead's "Service address or ZIP" is free text; the ZIP at its end
      // is the one thing parsed from it. A lead the caller cannot read is
      // not priced from: the quote still opens.
      let lead = null;
      try {
        const { loadLeadForConversion } = await import("@/lib/lead-conversion.server");
        lead = await loadLeadForConversion(supabase, orgId, data.leadId);
      } catch {
        lead = null;
      }
      const { loadQuoteLeadService, UNKNOWN_LEAD_SERVICE } =
        await import("@/lib/quote-lead-service");
      const leadService = lead
        ? await loadQuoteLeadService(supabase, orgId, lead.service_id, orgRes.data.service_lines)
        : UNKNOWN_LEAD_SERVICE;
      if (data.clientId && subject) {
        if (leadService) {
          subject = { ...subject, leadService, dogCount: lead?.dog_count ?? subject.dogCount };
        }
      } else if (lead) {
        const { parseLeadLocation, normalizeLeadFrequency } = await import("@/lib/lead-conversion");
        const loc = parseLeadLocation(lead.location);
        subject = {
          postalCode: loc.postalCode || null,
          accountType: "residential",
          dogCount: lead.dog_count ?? null,
          frequency: normalizeLeadFrequency(lead.frequency),
          ...(leadService ? { leadService } : {}),
        };
        subjectLabel = loc.postalCode || null;
      }
    }

    return {
      zones: (zonesRes.data ?? []) as QuotePricingZone[],
      standard,
      subject,
      subjectLabel,
      currentPlan,
      // A one-time cleanup's visit (D12): the owner's extra-visit price,
      // Settings → Client portal. Null when they price each one by hand.
      oneTimeVisitCents: (orgRes.data.one_off_price_cents as number | null | undefined) ?? null,
    };
  });
