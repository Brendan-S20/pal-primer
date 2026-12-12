import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { AuthedContext } from "@/lib/server-fn-context";
import { resolveCaller } from "@/lib/authz.server";
import { RECLEAN_WINDOW_DEFAULT_HOURS, RECLEAN_WINDOW_MAX_HOURS } from "@/lib/reclean";
import {
  MAX_CHECKLIST_ID,
  MAX_CHECKLIST_LABEL,
  MAX_CHECKLIST_TOTAL,
  checklistProblem,
  parseChecklist,
  type ChecklistItem,
} from "@/lib/visit-checklist";
import {
  SERVICE_LINES,
  serviceLinesAdditionProblem,
  serviceLinesOrDefault,
  serviceLinesProblem,
  type ServiceLine,
} from "@/lib/service-lines";
import { defaultServiceSeedsFor } from "@/lib/services";
import { seedTrainingPackage, seedTrainingSkills } from "@/lib/training-package-seed.server";
import { writeRefused } from "@/lib/error-tag";
import { saveNotFinished } from "@/lib/portal-error";

// What KIND of business this org is, for rendering.
//
// Distinct from entitlements, and the distinction is the whole point.
// `getMyEntitlements` answers "what has this org paid for" — a paywall, where
// the client-side check is a courtesy and requireEntitlement() on the server
// is the enforcement, because there is an adversary and bypassing it costs
// revenue.
//
// This answers "what does this org want to see", chosen by the owner about
// their own screens. There is no adversary: the person who could bypass it is
// the person who set it. So this one is presentational all the way down, and
// deliberately has NO server-side counterpart that throws.
//
// That is not laziness. Enforcing it server-side would convert a decluttering
// preference into hard failures in CSV import (a Jobber export marks companies
// commercial and would start erroring), in nightly repricing, and in visit
// booking — all paths that legitimately touch commercial rows on behalf of an
// org that has simply tidied its sidebar.
//
// Membership-only, like getMyEntitlements: every role can be told what kind of
// business they work for.

export type MyOrgFeatures = {
  /** Owner's answer to "do you serve HOAs, apartment complexes, dog parks?" */
  commercialAccounts: boolean;
  /** Whether commercial rows exist. Drives the explanation on the settings
   *  switch for why turning it off is refused — see the migration header. */
  hasCommercialData: boolean;
  /** Whether a tech needs a completion photo (or a stated reason) to finish. */
  requireCompletionPhoto: boolean;
  /** Re-clean guarantee: hours after a completed visit a customer can ask for
   *  a free re-clean from the portal. 0 is off. */
  recleanWindowHours: number;
  /** What a tech confirms on every visit. Empty until the owner writes one. */
  visitChecklist: ChecklistItem[];
  /** Whether the completion email lists the items the tech checked. */
  emailVisitChecklist: boolean;
  /** What the business runs (organizations.service_lines), raw. NULL when it
   *  could not be read -- callers go through serviceLinesOrDefault, which
   *  fails open to {pet_waste}. */
  serviceLines: string[] | null;
};

export const getMyOrgFeatures = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => loadMyOrgFeatures(context));

// Its own query when the row is not shared (see the note in loadMyOrgFeatures).
function serviceLinesAlone(supabase: AuthedContext["supabase"], orgId: string) {
  return supabase.from("organizations").select("service_lines").eq("id", orgId).maybeSingle();
}

/** getMyOrgFeatures's answer, also asked by getShellContext. */
export const loadMyOrgFeatures = createServerOnlyFn(
  async (context: AuthedContext): Promise<MyOrgFeatures> => {
    const { orgId } = await resolveCaller(context.supabase, context.userId);
    // One read of the row for every part of the shell that needs it, when this
    // request shares lookups (#900); null means read it as below.
    const { sharedOrgRow } = await import("@/lib/org-shared-row.server");
    const shared = await sharedOrgRow(context.supabase, orgId);
    const [{ data: org }, { data: hasData }, { data: lines }] = await Promise.all([
      shared
        ? Promise.resolve({ data: shared })
        : context.supabase
            .from("organizations")
            .select(
              "commercial_accounts, require_completion_photo, reclean_window_hours, visit_checklist, email_visit_checklist",
            )
            .eq("id", orgId)
            .maybeSingle(),
      context.supabase.rpc("org_has_commercial_data", { _org_id: orgId }),
      // Its own query, not a sixth column on the one above. If this build
      // reaches a database the migration has not reached yet, the missing
      // column fails THIS read alone -- service lines fall open to pet waste
      // -- instead of nulling the whole row and taking commercial accounts,
      // the photo rule and the checklist down with it.
      shared ? Promise.resolve({ data: shared }) : serviceLinesAlone(context.supabase, orgId),
    ]);
    return {
      commercialAccounts: !!(org as { commercial_accounts?: boolean } | null)?.commercial_accounts,
      hasCommercialData: !!hasData,
      requireCompletionPhoto:
        (org as { require_completion_photo?: boolean } | null)?.require_completion_photo !== false,
      recleanWindowHours: Number(
        (org as { reclean_window_hours?: number } | null)?.reclean_window_hours ??
          RECLEAN_WINDOW_DEFAULT_HOURS,
      ),
      visitChecklist: parseChecklist(
        (org as { visit_checklist?: unknown } | null)?.visit_checklist,
      ),
      emailVisitChecklist: !!(org as { email_visit_checklist?: boolean } | null)
        ?.email_visit_checklist,
      serviceLines: Array.isArray(lines?.service_lines) ? lines.service_lines : null,
    };
  },
);

export const setCommercialAccounts = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ enabled: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    // Through the RPC, not a table update: it re-checks manage_settings and
    // refuses to switch OFF while commercial clients, properties, stations or
    // DNA enrolment exist. Doing that check here instead would leave the
    // refusal one `.update()` away from being bypassed.
    const { error } = await context.supabase.rpc("set_org_commercial_accounts", {
      _enabled: data.enabled,
    });
    if (error) throw writeRefused(error, "setCommercialAccounts");
    return { ok: true, commercialAccounts: data.enabled };
  });

/** The business's photo rule for finishing a visit. complete_visit reads the
 *  column; a tech can still finish without a photo by saying why. */
export const setRequireCompletionPhoto = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ required: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    const { requirePermission } = await import("@/lib/authz.server");
    const { orgId } = await requirePermission(context.supabase, context.userId, "manage_settings");
    const { updateOwnOrg } = await import("@/lib/org-write.server");
    await updateOwnOrg(context.supabase, orgId, { require_completion_photo: data.required });
    return { ok: true, requireCompletionPhoto: data.required };
  });

/** The re-clean guarantee's window. portal_request_reclean reads the column,
 *  and the portal reads it to decide which visits offer "Request a re-clean";
 *  0 turns the offer off everywhere. The CHECK on the column is 0..168, and
 *  the validator says the same so the owner reads a sentence, not a
 *  constraint name. */
export const setRecleanWindowHours = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ hours: z.number().int().min(0).max(RECLEAN_WINDOW_MAX_HOURS) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { requirePermission } = await import("@/lib/authz.server");
    const { orgId } = await requirePermission(context.supabase, context.userId, "manage_settings");
    const { updateOwnOrg } = await import("@/lib/org-write.server");
    await updateOwnOrg(context.supabase, orgId, { reclean_window_hours: data.hours });
    return { ok: true, recleanWindowHours: data.hours };
  });

/** The visit checklist. complete_visit reads the column and refuses while a
 *  required item is unchecked; the CHECK on the column
 *  (visit_checklist_is_valid) holds the same limits as the validator here, so
 *  the owner reads a sentence rather than a constraint name. Labels are
 *  trimmed before they are stored, because the database copies them onto
 *  every visit completed against them. */
export const setVisitChecklist = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        items: z
          .array(
            z.object({
              id: z.string().min(1).max(MAX_CHECKLIST_ID),
              label: z.string().trim().min(1).max(MAX_CHECKLIST_LABEL),
              required: z.boolean(),
              // Omitted: asked on every visit, whatever the line.
              line: z.enum(SERVICE_LINES as unknown as [ServiceLine, ...ServiceLine[]]).optional(),
            }),
          )
          .max(MAX_CHECKLIST_TOTAL),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const problem = checklistProblem(data.items);
    if (problem) throw new Error(problem);
    const { requirePermission } = await import("@/lib/authz.server");
    const { orgId } = await requirePermission(context.supabase, context.userId, "manage_settings");
    const { updateOwnOrg } = await import("@/lib/org-write.server");
    await updateOwnOrg(context.supabase, orgId, { visit_checklist: data.items });
    return { ok: true, visitChecklist: data.items };
  });

/** Whether the completion email tells the customer what was checked. */
export const setEmailVisitChecklist = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ enabled: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    const { requirePermission } = await import("@/lib/authz.server");
    const { orgId } = await requirePermission(context.supabase, context.userId, "manage_settings");
    const { updateOwnOrg } = await import("@/lib/org-write.server");
    await updateOwnOrg(context.supabase, orgId, { email_visit_checklist: data.enabled });
    return { ok: true, emailVisitChecklist: data.enabled };
  });

async function ensureDefaultServicesForLines(
  supabase: any,
  orgId: string,
  lines: readonly ServiceLine[],
): Promise<void> {
  const seeds = defaultServiceSeedsFor(lines);
  if (seeds.length === 0) return;

  const { data: existing, error: readError } = await supabase
    .from("services")
    .select("name, service_line")
    .eq("organization_id", orgId);
  if (readError) throw saveNotFinished("ensureDefaultServicesForLines", readError);

  const have = new Set(
    ((existing ?? []) as { name?: string | null }[])
      .map((s) => s.name?.trim().toLowerCase())
      .filter(Boolean) as string[],
  );
  // Match the database's ensure_default_services: an owner may have renamed
  // the default to "Weekly scoop". Keep that row, including its saved prices
  // and active state, rather than adding a second pet-waste service.
  const hasPetWaste = (existing ?? []).some(
    (s: { service_line: string }) => s.service_line === "pet_waste",
  );

  for (const seed of seeds) {
    if (seed.service_line === "pet_waste" && hasPetWaste) continue;
    const key = seed.name.trim().toLowerCase();
    if (have.has(key)) continue;
    const { error } = await supabase.from("services").insert({
      ...seed,
      name: seed.name.trim(),
      organization_id: orgId,
    });
    if (error) {
      if (error.code === "23505") {
        have.add(key);
        continue;
      }
      throw saveNotFinished("ensureDefaultServicesForLines", error);
    }
    have.add(key);
  }
}

/** A brand-new business starts on the line its owner came for (site-r2-03 /
 *  F-06): signup from /services/dog-training stores `{training}`, not the
 *  column default `{pet_waste}`.
 *
 *  Called by bootstrapOrganization only for a caller who belonged to no
 *  business before the call. It writes only while the org still holds the
 *  bare default -- an answer anybody chose is never replaced by a link -- and
 *  only a line the platform switch says is bookable, the same launch gate
 *  setServiceLines applies. Same write path as setServiceLines (updateOwnOrg
 *  as the owner, then the idempotent service seeds), so nothing is widened.
 *  Returns the lines it stored, or null when it left the org alone. */
export const startNewOrgOnRequestedLine = createServerOnlyFn(
  async (
    supabase: AuthedContext["supabase"],
    orgId: string,
    line: ServiceLine,
  ): Promise<ServiceLine[] | null> => {
    if (line === "pet_waste" || serviceLinesProblem([line])) return null;
    const { data: org, error } = await supabase
      .from("organizations")
      .select("service_lines")
      .eq("id", orgId)
      .maybeSingle();
    if (error) throw saveNotFinished("startNewOrgOnRequestedLine", error);
    const current = org?.service_lines;
    const onlyDefault =
      Array.isArray(current) && current.length === 1 && current[0] === "pet_waste";
    if (!onlyDefault) return null;
    const { loadServiceLineAvailability } = await import("@/lib/service-line-availability.server");
    if (serviceLinesAdditionProblem(["pet_waste"], [line], await loadServiceLineAvailability())) {
      return null;
    }
    const lines: ServiceLine[] = [line];
    const { updateOwnOrg } = await import("@/lib/org-write.server");
    await updateOwnOrg(supabase, orgId, { service_lines: lines });
    await ensureDefaultServicesForLines(supabase, orgId, lines);
    if (line === "training") {
      await seedTrainingPackage(supabase, orgId);
      await seedTrainingSkills(supabase, orgId);
    }
    return lines;
  },
);

/** What the business runs. Written the way the photo rule and the checklist
 *  are -- manage_settings, then a plain update through updateOwnOrg under the
 *  "Settings managers update own org" policy -- so nothing is widened; the
 *  CHECK on the column (service_lines_are_valid) holds the same rule as the
 *  validator here, which exists so the owner reads a sentence rather than a
 *  constraint name.
 *
 *  It never refuses a set because of the org's data. Unlike commercial
 *  accounts, nothing hidden by dropping pet waste is billing anybody (the
 *  modules that could -- a configured first cleanup, area pricing on a zone,
 *  a seasonal campaign -- stay visible while they are configured), and the
 *  rows themselves are untouched.
 *
 *  The one refusal is a launch gate: a line that is not bookable on the
 *  platform switch (read at runtime, #531) cannot be added. A line the org already has is kept, so saving an
 *  unrelated change never fails for a business that runs one. */
export const setServiceLines = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        lines: z
          .array(z.enum(SERVICE_LINES as unknown as [ServiceLine, ...ServiceLine[]]))
          .min(1)
          .max(SERVICE_LINES.length),
        /** Sent by step 1 of /setup while that step is not done (#915): the
         *  lines just chosen also choose a new business's completion-photo
         *  default. The server re-checks that the business really is new
         *  (lib/new-business-defaults.server.ts); Settings never sends it. */
        atSetup: z.boolean().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const problem = serviceLinesProblem(data.lines);
    if (problem) throw new Error(problem);
    const { requirePermission } = await import("@/lib/authz.server");
    const { orgId } = await requirePermission(context.supabase, context.userId, "manage_settings");
    // A line that is Coming soon can be kept or dropped, never added.
    // Read, not assumed: a failed read must not pass as {pet_waste} and
    // refuse a line the org already runs.
    const { data: org, error } = await context.supabase
      .from("organizations")
      .select("service_lines")
      .eq("id", orgId)
      .maybeSingle();
    if (error) throw saveNotFinished("setServiceLines", error);
    const { loadServiceLineAvailability } = await import("@/lib/service-line-availability.server");
    const adding = serviceLinesAdditionProblem(
      serviceLinesOrDefault(org?.service_lines),
      data.lines,
      await loadServiceLineAvailability(),
    );
    if (adding) throw new Error(adding);
    const { updateOwnOrg } = await import("@/lib/org-write.server");
    await updateOwnOrg(context.supabase, orgId, { service_lines: data.lines });
    // A walking, sitting, grooming or training business being set up starts
    // without the completion-photo rule; one that scoops keeps it (#915).
    // Never at the cost of the lines just saved: a failure leaves the
    // setting as it was, which Settings -> Business defaults still changes.
    if (data.atSetup) {
      try {
        const { followNewBusinessPhotoDefault } =
          await import("@/lib/new-business-defaults.server");
        await followNewBusinessPhotoDefault(
          context.supabase,
          orgId,
          serviceLinesOrDefault(org?.service_lines),
          data.lines,
        );
      } catch (e) {
        console.error("completion-photo default not applied (continuing without it)", e);
      }
    }
    await ensureDefaultServicesForLines(context.supabase, orgId, data.lines);
    if (data.lines.includes("training")) {
      await seedTrainingPackage(context.supabase, orgId);
      await seedTrainingSkills(context.supabase, orgId);
    }
    return { ok: true, serviceLines: data.lines };
  });
