// One answer to "what do I charge per visit" (#766).
//
// ── WHAT WAS WRONG ─────────────────────────────────────────────────────────
//
// Setup's service-area step asks for a price per visit and a price per extra
// dog, and wrote them to the new zone and nowhere else. Two other places in
// Settings ask the same question and were left blank:
//
//   - Settings > Business > Standard pricing reads
//     organizations.std_base_price_cents / std_per_dog_addl_cents;
//   - Settings > Services lists "Pet waste removal" with services.base_price_cents,
//     which signup seeds as NULL ("no price").
//
// At Detroit Doo Disposal the zone said $25 and Standard said $30: two answers,
// and the owner's reasonable conclusion was that setup had not saved.
//
// So the setup price also fills those two, ONLY where they are still empty.
// Nothing an owner has already typed in Settings is ever overwritten from here.

import { createServerFn } from "@tanstack/react-start";
import { writeRefused, readRefused } from "@/lib/error-tag";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { PET_WASTE_SERVICE_NAME, SERVICE_NAME_MAX } from "@/lib/services";

type StarterRow = { id: string; name: string; is_starter?: boolean | null };

/**
 * The business's starting pet-waste service among its pet-waste rows: the one
 * flagged is_starter, else (before 20261128120000, or never flagged) the one
 * still carrying the seed's name. Writes then go to it by id.
 */
export function setupStarterService<S extends StarterRow>(rows: readonly S[]): S | null {
  return (
    rows.find((r) => r.is_starter) ?? rows.find((r) => r.name === PET_WASTE_SERVICE_NAME) ?? null
  );
}

// Every column: naming is_starter would fail until its migration has run.
async function petWasteRows(db: any, orgId: string): Promise<StarterRow[]> {
  const { data, error } = await db
    .from("services")
    .select("*")
    .eq("organization_id", orgId)
    .eq("service_line", "pet_waste");
  if (error) throw readRefused(error, "petWasteRows");
  return (data ?? []) as StarterRow[];
}

/**
 * The starting service setup may rename, or null. Only a FLAGGED row is
 * offered: without the flag a new name could move which service is the
 * default price.
 */
export const getSetupStarterService = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { resolveCaller } = await import("@/lib/authz.server");
    const { orgId } = await resolveCaller(context.supabase, context.userId);
    const row = (await petWasteRows(context.supabase, orgId)).find((r) => r.is_starter);
    return { starter: row ? { id: row.id, name: row.name } : null };
  });

export const renameSetupStarterService = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        serviceId: z.string().uuid(),
        name: z.string().trim().min(1).max(SERVICE_NAME_MAX),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { requirePermission } = await import("@/lib/authz.server");
    const { orgId } = await requirePermission(context.supabase, context.userId, "manage_pricing");
    const db = context.supabase as any;
    const { data: rows, error } = await db
      .from("services")
      .update({ name: data.name })
      .eq("id", data.serviceId)
      .eq("organization_id", orgId)
      .eq("service_line", "pet_waste")
      .eq("is_starter", true)
      .select("id");
    if (error) {
      const { serviceWriteError } = await import("@/lib/services.functions");
      throw serviceWriteError(error);
    }
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new Error("The service name was not saved. Name it on Settings › Services.");
    }
    return { name: data.name };
  });

const cents = z.number().int().min(0).max(1_000_000);

export const adoptSetupAreaPrice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ basePriceCents: cents, perDogAddlCents: cents }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { requirePermission } = await import("@/lib/authz.server");
    const { orgId } = await requirePermission(supabase, userId, "manage_pricing");
    const db = supabase as any;

    // ── Standard pricing ──
    const { data: org, error: readError } = await db
      .from("organizations")
      .select("std_base_price_cents, std_per_dog_addl_cents")
      .eq("id", orgId)
      .single();
    if (readError) throw writeRefused(readError, "adoptSetupAreaPrice");
    const base: number | null = org?.std_base_price_cents ?? null;
    const dog: number | null = org?.std_per_dog_addl_cents ?? null;
    let standardSet = false;
    if (base === null || dog === null) {
      // The same SECURITY DEFINER write Settings > Business uses: it sets both
      // columns, so the one already chosen is passed back unchanged.
      const { error } = await db.rpc("update_org_standard_pricing", {
        _org_id: orgId,
        _std_base_price_cents: base ?? data.basePriceCents,
        _std_per_dog_addl_cents: dog ?? data.perDogAddlCents,
      });
      if (error) throw writeRefused(error, "adoptSetupAreaPrice");
      standardSet = true;
    }

    // ── The starting pet-waste service, while it still has no price ──
    const starter = setupStarterService(await petWasteRows(db, orgId));
    let servicePriced = false;
    if (starter) {
      const { data: rows, error: svcError } = await db
        .from("services")
        .update({ base_price_cents: data.basePriceCents, extra_pet_cents: data.perDogAddlCents })
        .eq("id", starter.id)
        .eq("organization_id", orgId)
        .is("base_price_cents", null)
        .select("id");
      if (svcError) throw writeRefused(svcError, "adoptSetupAreaPrice");
      servicePriced = Array.isArray(rows) && rows.length > 0;
    }

    // The standard price as it now stands (#860): what a zone with no
    // override of its own charges. Setup compares the price it was given
    // against this and gives its first zone an override only if they differ,
    // so the first area follows Settings → Services instead of freezing a
    // copy of today's number.
    const { loadPetWasteStandard } = await import("@/lib/standard-price");
    const std = await loadPetWasteStandard(db, orgId);
    return {
      standardSet,
      servicePriced,
      standardBaseCents: (std?.base_price_cents ?? null) as number | null,
      standardPerDogCents: (std?.base_price_cents == null ? null : (std.extra_pet_cents ?? 0)) as
        number | null,
    };
  });
