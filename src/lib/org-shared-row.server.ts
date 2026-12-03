// One read of the business's row for everything the shell asks of it (#900).
//
// Within one getShellParts request the features, the trial banner, the billing
// banner and the clock each read the organizations row with their own column
// list: four requests for one row. When the handler opted into sharing
// (shareCallerLookups), they read it once with every column they need and each
// takes its own columns from it.
//
// This only ever saves requests. If the combined read fails (a column this
// database does not have yet, a missing row, a refused read) it answers null
// and every caller reads exactly what it read before, with the same error
// handling. A client nobody registered gets null as well.

import { isSharingLookups, sharedLookup } from "@/lib/caller-lookup.server";

type OrgRowClient = {
  from(table: "organizations"): {
    select(columns: string): {
      eq(
        column: "id",
        value: string,
      ): {
        maybeSingle(): PromiseLike<{
          data: Record<string, unknown> | null;
          error: { message: string } | null;
        }>;
      };
    };
  };
};

/** The shared row, or null: read it the way you always did. */
export async function sharedOrgRow(
  supabase: unknown,
  orgId: string,
): Promise<Record<string, any> | null> {
  if (!isSharingLookups(supabase)) return null;
  return sharedLookup(supabase, `org-shared-row:${orgId}`, async () => {
    try {
      const { data, error } = await (supabase as OrgRowClient)
        .from("organizations")
        // The union of what the shell's parts read from the row: the features
        // (org-features.functions.ts), the clock's timezone
        // (time-clock.functions.ts) and the billing row (billing-state.server.ts).
        .select(
          "commercial_accounts, require_completion_photo, reclean_window_hours, visit_checklist, email_visit_checklist, service_lines, timezone, id, name, active_client_count, billing_status, plan_status, plan_id, stripe_customer_id, stripe_subscription_id, current_period_end, suspended_at, grace_expires_at, trial_ends_at, created_at",
        )
        .eq("id", orgId)
        .maybeSingle();
      return error || !data ? null : data;
    } catch {
      return null;
    }
  });
}
