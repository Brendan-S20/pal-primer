// One audit row for a platform admin action, for the callers that must not
// lose it quietly. supabase-js returns `{ error }` from an insert instead of
// throwing, so a bare `try { await insert } catch {}` never sees a failed
// write. This logs the returned error and never throws: the admin action has
// already happened and must not fail because its log line did.

type AuditRow = {
  actorUserId: string;
  organizationId: string | null;
  action: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
};

/** A message safe to store: Stripe, webhook and Twilio-style secrets removed, capped. */
export function redactForAudit(text: string): string {
  return String(text ?? "")
    .replace(/\b(?:sk|rk|pk|whsec)_(?:live_|test_)?[A-Za-z0-9*._-]{4,}/g, "[key]")
    .replace(/\b[A-Z]{2}[0-9a-fA-F]{32}\b/g, "[id]")
    .replace(/\b[0-9a-f]{32}\b/gi, "[secret]")
    .slice(0, 500);
}

export async function writeAuditRow(db: any, row: AuditRow): Promise<void> {
  try {
    const { error } = await db.from("platform_admin_audit").insert({
      actor_user_id: row.actorUserId,
      organization_id: row.organizationId,
      action: row.action,
      before_json: row.before,
      after_json: row.after,
    });
    if (error) console.error(`audit row ${row.action} not written`, error.message);
  } catch (e) {
    console.error(`audit row ${row.action} not written`, (e as Error)?.message ?? e);
  }
}
