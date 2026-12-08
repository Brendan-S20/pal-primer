// Shared visit-generation kick (QA follow-up 1.6): every mutation that can
// change the schedule (service create/edit/resume, wizard onboarding) calls
// this instead of waiting for the nightly job, so an active service never
// sits with zero visits. Generation is idempotent (ON CONFLICT DO NOTHING
// in generate_visits_core), so calling it repeatedly is safe.

export const GENERATION_HORIZON_DAYS = 60;

function horizonISO(): string {
  const through = new Date();
  through.setDate(through.getDate() + GENERATION_HORIZON_DAYS);
  return `${through.getFullYear()}-${String(through.getMonth() + 1).padStart(2, "0")}-${String(through.getDate()).padStart(2, "0")}`;
}

/** For a signed-in user's client. generate_visits_through checks
 *  can_write_org(auth.uid(), org), so it refuses the service role. */
export async function generateVisitHorizon(supabase: any, orgId: string): Promise<number> {
  const throughISO = horizonISO();
  const { data, error } = await supabase.rpc("generate_visits_through", {
    _org_id: orgId,
    _through: throughISO,
  });
  if (error) {
    // Non-fatal: the mutation that triggered this already succeeded; the
    // nightly job will still catch up. Surface in logs for diagnosis.
    console.warn("visit generation failed:", error.message);
    return 0;
  }
  return (data as number) ?? 0;
}

/** The same horizon for a caller with no signed-in user (the Stripe webhook
 *  provisioning an online signup). generate_visits_through raised "Not
 *  authorized" there, the error was swallowed above, and a customer who had
 *  just paid saw no visits until the nightly job. generate_visits_core is
 *  granted to service_role only. Pass the service-role client. */
export async function generateVisitHorizonAsService(admin: any, orgId: string): Promise<number> {
  // rpc-role: service (only the service-role client reaches this)
  const { data, error } = await admin.rpc("generate_visits_core", {
    _org_id: orgId,
    _through: horizonISO(),
  });
  if (error) {
    console.warn("visit generation failed:", error.message);
    return 0;
  }
  return (data as number) ?? 0;
}
