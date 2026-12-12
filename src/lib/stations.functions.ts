import { createServerFn } from "@tanstack/react-start";
import { errorTag, writeRefused, readRefused } from "@/lib/error-tag";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { isValidLabel } from "@/lib/dna-linkage";
import { lastServicedByStation } from "@/lib/stop-facts";
import { resolveCaller } from "@/lib/authz.server";

// The existing sentence (en.ts stations.couldNotLoad). The server cannot reach
// the i18n bundle, so the text is repeated here and pinned by a test.
export const STATIONS_COULD_NOT_LOAD =
  "Couldn't load this property's stations. Try again in a moment.";

async function orgId(supabase: any, userId: string): Promise<string> {
  // Through the shared gate, so a person whose access is turned off is
  // refused here as everywhere else (20261009180000).
  return (await resolveCaller(supabase, userId)).orgId;
}

export const listStations = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ propertyId: z.string().uuid().optional(), clientId: z.string().uuid().optional() }).parse(d))
  .handler(async ({ data, context }) => {
    let q = context.supabase
      .from("waste_stations")
      .select("*")
      .order("sort_order")
      .order("station_number")
      .order("label");
    if (data.propertyId) q = q.eq("property_id", data.propertyId);
    if (data.clientId) q = q.eq("client_id", data.clientId);
    const { data: rows, error } = await q;
    if (error) {
      console.error("listStations: load failed", errorTag(error));
      throw new Error(STATIONS_COULD_NOT_LOAD);
    }
    const stations = rows ?? [];
    // Last-serviced per station: newest visit date across its service logs.
    // Written only by log_station_service, when somebody services the
    // station; completing a visit no longer logs every station (#658).
    const ids = stations.map((s: any) => s.id);
    // The same rule the tech's stop card uses (lib/stop-facts), so "last
    // serviced" is one answer in two places.
    let lastServiced: Record<string, string> = {};
    if (ids.length) {
      const { data: logs } = await context.supabase
        .from("station_service_logs")
        .select("waste_station_id, serviced_at, visits(scheduled_on)")
        .in("waste_station_id", ids);
      lastServiced = lastServicedByStation((logs ?? []) as any[]);
    }
    return {
      stations: stations.map((s: any) => ({
        ...s,
        last_serviced_on: lastServiced[s.id] ?? null,
      })),
    };
  });

export const upsertStation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({
    id: z.string().uuid().optional(),
    clientId: z.string().uuid(),
    propertyId: z.string().uuid(),
    label: z.string().min(1).max(120),
    // Optional note ("behind the mail kiosk"); the map marker is the location.
    locationDescription: z.string().max(300).optional().nullable(),
    linerSize: z.string().max(60).optional().nullable(),
    latitude: z.number().min(-90).max(90).optional().nullable(),
    longitude: z.number().min(-180).max(180).optional().nullable(),
    // Must match one of the property's commercial_sections values.
    section: z.string().max(120).optional().nullable(),
    active: z.boolean().optional(),
    sortOrder: z.number().int().optional(),
  })
    .refine((v) => (v.latitude == null) === (v.longitude == null), {
      message: "Latitude and longitude must be set together",
    })
    .parse(d))
  .handler(async ({ data, context }) => {
    if (!isValidLabel(data.label)) {
      throw new Error("Enter a station label (not blank or a placeholder).");
    }
    const org = await orgId(context.supabase, context.userId);
    // capacity_liners is intentionally no longer written (QA round 8).
    const payload: any = {
      organization_id: org,
      client_id: data.clientId,
      property_id: data.propertyId,
      label: data.label,
      location_description: data.locationDescription ?? null,
      liner_size: data.linerSize ?? null,
      latitude: data.latitude ?? null,
      longitude: data.longitude ?? null,
      section: data.section ?? null,
      active: data.active ?? true,
      sort_order: data.sortOrder ?? 0,
      updated_at: new Date().toISOString(),
    };
    if (data.id) {
      const { error } = await context.supabase.from("waste_stations").update(payload).eq("id", data.id);
      if (error) throw writeRefused(error, "upsertStation");
      return { id: data.id };
    }
    const { data: row, error } = await context.supabase.from("waste_stations").insert(payload).select("id").single();
    if (error) throw writeRefused(error, "upsertStation");
    return { id: row!.id as string };
  });

export const deleteStation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("waste_stations").delete().eq("id", data.id);
    if (error) throw writeRefused(error, "deleteStation");
    return { ok: true };
  });

// Renumber a property's stations to a clean 1..n integer sequence (G7).
export const renumberStations = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ propertyId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: n, error } = await context.supabase.rpc("renumber_property_stations", {
      _property_id: data.propertyId,
    });
    if (error) throw writeRefused(error, "renumberStations");
    return { renumbered: (n as number) ?? 0 };
  });

export const getVisitStations = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ visitId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: visit, error: ve } = await context.supabase
      .from("visits").select("id, property_id, client_id").eq("id", data.visitId).single();
    if (ve) throw readRefused(ve, "getVisitStations");
    const [stations, logs] = await Promise.all([
      context.supabase.from("waste_stations").select("*").eq("property_id", visit.property_id).eq("active", true).order("sort_order").order("label"),
      context.supabase.from("station_service_logs").select("*").eq("visit_id", data.visitId),
    ]);
    if (stations.error) throw readRefused(stations.error, "getVisitStations");
    if (logs.error) throw readRefused(logs.error, "getVisitStations");
    return { stations: stations.data ?? [], logs: logs.data ?? [] };
  });

// `servicedAt` is when the tech was actually at the station. Only the offline
// replay sends it — an online save is happening now and says nothing, which is
// why the RPC parameter defaults to now(). The database bounds it to the last
// seven days and falls back to now() outside that, so a wrong device clock
// cannot back-date a proof-of-service record.
export const logStationService = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        visitId: z.string().uuid(),
        wasteStationId: z.string().uuid(),
        bagsCollected: z.number().int().min(0).max(9999).default(0),
        linerReplaced: z.boolean().default(false),
        refillBagsAdded: z.number().int().min(0).max(9999).default(0),
        notes: z.string().max(500).optional(),
        photoUrl: z.string().url().optional(),
        servicedAt: z.string().datetime().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: id, error } = await context.supabase.rpc("log_station_service", {
      _visit_id: data.visitId,
      _waste_station_id: data.wasteStationId,
      _bags_collected: data.bagsCollected,
      _liner_replaced: data.linerReplaced,
      _refill_bags_added: data.refillBagsAdded,
      _notes: data.notes ?? undefined,
      _photo_url: data.photoUrl ?? undefined,
      _serviced_at: data.servicedAt ?? undefined,
    });
    if (error) throw writeRefused(error, "logStationService");
    return { id: id as string };
  });

// ---------- Facilities & Manifests ----------

export const listFacilities = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase.from("waste_disposal_facilities").select("*").order("name");
    if (error) throw readRefused(error, "listFacilities");
    return { facilities: data ?? [] };
  });

export const upsertFacility = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({
    id: z.string().uuid().optional(),
    name: z.string().min(1).max(200),
    address: z.string().max(300).optional().nullable(),
    notes: z.string().max(500).optional().nullable(),
    active: z.boolean().optional(),
  }).parse(d))
  .handler(async ({ data, context }) => {
    const org = await orgId(context.supabase, context.userId);
    const payload: any = {
      organization_id: org,
      name: data.name,
      address: data.address ?? null,
      notes: data.notes ?? null,
      active: data.active ?? true,
      updated_at: new Date().toISOString(),
    };

    // Coordinates, because the route planner needs them and an address does
    // not help it. staff_start_point falls back to the nearest disposal site
    // when a technician has no start address of their own and the business
    // has no location on file — see 20260815180000 — and "nearest" is not a
    // question a text address can answer.
    //
    // Cleared when the address is, rather than left pointing at wherever the
    // site used to be: stale coordinates are worse than none, because the
    // planner trusts them.
    if (data.address) {
      const { geocodeAddress } = await import("@/lib/geocode.server");
      const geo = await geocodeAddress({ street: data.address });
      payload.latitude = geo?.latitude ?? null;
      payload.longitude = geo?.longitude ?? null;
    } else {
      payload.latitude = null;
      payload.longitude = null;
    }
    if (data.id) {
      const { error } = await context.supabase.from("waste_disposal_facilities").update(payload).eq("id", data.id);
      if (error) throw writeRefused(error, "upsertFacility");
      return { id: data.id };
    }
    const { data: row, error } = await context.supabase.from("waste_disposal_facilities").insert(payload).select("id").single();
    if (error) throw writeRefused(error, "upsertFacility");
    return { id: row!.id as string };
  });

export const listManifests = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ from: z.string().optional(), to: z.string().optional() }).parse(d))
  .handler(async ({ data, context }) => {
    let q = context.supabase
      .from("waste_disposal_manifests")
      .select("*, waste_disposal_facilities(name), staff(display_name)")
      .order("disposed_on", { ascending: false })
      .order("disposed_at", { ascending: false })
      .limit(200);
    if (data.from) q = q.gte("disposed_on", data.from);
    if (data.to) q = q.lte("disposed_on", data.to);
    const { data: rows, error } = await q;
    if (error) throw readRefused(error, "listManifests");
    return { manifests: rows ?? [] };
  });

export const createManifest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({
    facilityId: z.string().uuid().optional().nullable(),
    disposedOn: z.string(),
    weightLbs: z.number().min(0).max(100000).optional(),
    bagCount: z.number().int().min(0).max(100000).optional(),
    ticketNumber: z.string().max(120).optional(),
    notes: z.string().max(500).optional(),
    // A waste-receipts storage path ({org}/{ts}.{ext}), not a full URL —
    // display signs it on demand (punch list #16).
    photoUrl: z.string().max(500).optional(),
  }).parse(d))
  .handler(async ({ data, context }) => {
    const org = await orgId(context.supabase, context.userId);
    const { data: staffRow } = await context.supabase
      .from("staff").select("id").eq("user_id", context.userId).eq("organization_id", org).maybeSingle();
    const { data: row, error } = await context.supabase.from("waste_disposal_manifests").insert({
      organization_id: org,
      staff_id: staffRow?.id ?? null,
      facility_id: data.facilityId ?? null,
      disposed_on: data.disposedOn,
      weight_lbs: data.weightLbs ?? null,
      bag_count: data.bagCount ?? null,
      ticket_number: data.ticketNumber ?? null,
      notes: data.notes ?? null,
      photo_url: data.photoUrl ?? null,
    }).select("id").single();
    if (error) throw writeRefused(error, "createManifest");
    return { id: row!.id as string };
  });

export const deleteManifest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("waste_disposal_manifests").delete().eq("id", data.id);
    if (error) throw writeRefused(error, "deleteManifest");
    return { ok: true };
  });
