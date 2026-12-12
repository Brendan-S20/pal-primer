import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requirePermission } from "@/lib/authz.server";
import { hasPermission } from "@/lib/permissions";
import { bookGroomAppointment } from "@/lib/groom-booking.server";
import { COAT_TYPES, petSize, type CoatType, type PetSize } from "@/lib/groom";
import { vaccineStatus } from "@/lib/vaccines";
import { loadVaccineSettings } from "@/lib/vaccines.server";
import { readRefused } from "@/lib/error-tag";

const bookSchema = z.object({
  clientId: z.string().uuid(),
  propertyId: z.string().uuid(),
  serviceId: z.string().uuid(),
  petIds: z.array(z.string().uuid()).min(1).max(20),
  addons: z
    .array(
      z.object({
        addonServiceId: z.string().uuid(),
        quantity: z.number().int().min(1).max(20),
      }),
    )
    .max(20),
  scheduledOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  everyWeeks: z.number().int().min(1).max(26).nullable(),
  staffId: z.string().uuid().nullable(),
  parkingNotes: z.string().max(1000).nullable(),
  // Van hookups at the address (#412). Absent leaves them as they are.
  vanPower: z.boolean().optional(),
  vanWater: z.boolean().optional(),
  acknowledgeWarning: z.boolean(),
});

export const bookGroom = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => bookSchema.parse(d))
  .handler(async ({ data, context }) => {
    // Booking, not pricing (#616): a groom takes no price from the caller.
    // bookGroomAppointment prices it from the business's own groom grid
    // (service, size rules, add-ons), so the front desk books at that price
    // and there is nothing for it to override.
    const caller = await requirePermission(context.supabase, context.userId, "booking");
    // Not on a day that is already over, on the business's calendar (#654).
    const { refusePastDay } = await import("@/lib/booking-dates.server");
    await refusePastDay(context.supabase, caller.orgId, data.scheduledOn);
    if (hasPermission(caller.role, "manage_pricing", caller.overrides)) {
      return bookGroomAppointment(context.supabase, {
        ...data,
        orgId: caller.orgId,
        actorUserId: context.userId,
      });
    }
    // The subscriptions write policy is manage_pricing and stays so, so a
    // dispatcher's groom is written as the service role, the way the booking
    // link's webhook writes one (#560), after bookGroomAppointment has checked
    // the client, address, service and pets are this organization's. The
    // groomer is assigned through the dispatcher's own client, because
    // reassign_visit checks the signed-in user.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return bookGroomAppointment(supabaseAdmin, {
      ...data,
      orgId: caller.orgId,
      actorUserId: context.userId,
      asService: true,
      assignDb: context.supabase,
    });
  });

/** The grooms already holding a groomer's day, so the dialog can show what is open. */
export const groomDayBookings = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        staffId: z.string().uuid().nullable(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { orgId } = await requirePermission(supabase, userId, "booking");
    let q = supabase
      .from("visits")
      .select("start_time, duration_min, groom_summary")
      .eq("organization_id", orgId)
      .eq("scheduled_on", data.date)
      .in("status", ["scheduled", "in_progress", "completed"])
      .not("start_time", "is", null)
      .order("start_time");
    q = data.staffId ? q.eq("assigned_staff_id", data.staffId) : q.is("assigned_staff_id", null);
    const { data: rows, error } = await q;
    if (error) throw readRefused(error, "groomDayBookings");
    return (rows ?? []).map((r) => ({
      start: (r.start_time as string).slice(0, 5),
      minutes: r.duration_min ?? 0,
      summary: r.groom_summary,
    }));
  });

function coatOf(value: unknown): CoatType | null {
  return typeof value === "string" && (COAT_TYPES as readonly string[]).includes(value)
    ? (value as CoatType)
    : null;
}

/** What the book-a-groom dialog needs. The same permission as booking. */
export const groomBookingOptions = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ clientId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { orgId } = await requirePermission(supabase, userId, "booking");
    const { data: client, error: cErr } = await supabase
      .from("clients")
      .select("id, organization_id")
      .eq("id", data.clientId)
      .maybeSingle();
    if (cErr) throw readRefused(cErr, "groomBookingOptions");
    if (!client || client.organization_id !== orgId)
      throw new Error("That client is not in your organization.");

    const [props, services, dogs, addons, staff, rules, settings] = await Promise.all([
      supabase
        .from("properties")
        .select("id, street, city, parking_notes, van_power_available, van_water_available")
        .eq("client_id", data.clientId)
        .eq("organization_id", orgId)
        .is("archived_at", null)
        .order("created_at"),
      supabase
        .from("services")
        .select(
          "id, name, price_unit, base_price_cents, extra_pet_cents, default_duration_min, active",
        )
        .eq("organization_id", orgId)
        .eq("service_line", "mobile_grooming")
        .eq("active", true)
        .order("name"),
      supabase
        .from("dogs")
        .select("id, property_id, name, breed, weight_class, weight_lb, coat_type")
        .eq("organization_id", orgId)
        .not("active", "is", false),
      supabase
        .from("addon_services")
        .select("id, name, unit_price_cents, duration_min, service_line, active")
        .eq("organization_id", orgId)
        .eq("active", true)
        .order("name"),
      supabase
        .from("staff")
        .select("id, display_name, is_field_tech, active")
        .eq("organization_id", orgId)
        .eq("active", true)
        .order("display_name"),
      supabase
        .from("service_size_rules")
        .select("service_id, size, coat_type, duration_min, price_cents")
        .eq("organization_id", orgId),
      loadVaccineSettings(supabase, orgId),
    ]);
    for (const res of [props, services, dogs, addons, staff, rules]) {
      if (res.error) throw readRefused(res.error, "groomBookingOptions");
    }

    const propertyIds = new Set((props.data ?? []).map((p) => p.id));
    const petRows = (dogs.data ?? []).filter((d) => propertyIds.has(d.property_id));
    let vaccines: Array<{
      dog_id: string;
      vaccine: string;
      expires_on: string;
      source: string;
      verified_at: string | null;
    }> = [];
    if (settings.enabled && petRows.length > 0) {
      const { data: rows, error } = await supabase
        .from("pet_vaccinations")
        .select("dog_id, vaccine, expires_on, source, verified_at, rejected_at")
        .eq("organization_id", orgId)
        .in(
          "dog_id",
          petRows.map((d) => d.id),
        );
      if (error) throw readRefused(error, "groomBookingOptions");
      // A rejected upload is not a record; the dialog never sees it.
      vaccines = (rows ?? []).filter((r) => !r.rejected_at);
    }

    return {
      today: settings.today,
      bufferMin: settings.bufferMin,
      requiredVaccines: settings.required,
      vaccineRule: settings.enabled ? settings.rule : ("off" as const),
      properties: props.data ?? [],
      services: services.data ?? [],
      rules: (rules.data ?? []).map((r) => ({
        service_id: r.service_id,
        size: r.size as PetSize,
        coat_type: coatOf(r.coat_type),
        duration_min: r.duration_min,
        price_cents: r.price_cents,
      })),
      pets: petRows.map((d) => {
        const records = vaccines.filter((v) => v.dog_id === d.id);
        const status =
          settings.enabled && settings.rule !== "off"
            ? vaccineStatus(records, settings.required, settings.today).overall
            : ("ok" as const);
        return {
          id: d.id,
          property_id: d.property_id,
          name: d.name,
          breed: d.breed,
          size: petSize(d.weight_class, d.weight_lb == null ? null : Number(d.weight_lb)),
          coat_type: coatOf(d.coat_type),
          vaccine: status,
          // The dialog checks every date the plan lands on with the same rule.
          vaccineRecords: records.map(({ vaccine, expires_on, source, verified_at }) => ({
            vaccine,
            expires_on,
            source,
            verified_at,
          })),
        };
      }),
      // An add-on with no line is not "any service" (#640): only the ones the
      // business marked for grooming are offered on a groom.
      addons: (addons.data ?? []).filter((a) => a.service_line === "mobile_grooming"),
      staff: (staff.data ?? []).filter((s) => s.is_field_tech),
    };
  });
