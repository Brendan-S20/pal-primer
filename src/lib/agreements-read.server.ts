// Which of these clients still owe a signature on a required agreement.
import { agreementsNotSetUp, toAgreement, unsigned } from "@/lib/agreements";
import { readRefused } from "@/lib/error-tag";

export async function loadUnsignedRequired(
  supabase: unknown,
  clientIds: string[],
): Promise<Record<string, string[]>> {
  const db = supabase as any;
  // The caller's own read of clients decides which of these they may ask about.
  const clients = await db.from("clients").select("id, organization_id").in("id", clientIds);
  if (clients.error) throw readRefused(clients.error, "loadUnsignedRequired");
  const rows = (clients.data ?? []) as { id: string; organization_id: string }[];
  if (!rows.length) return {};

  const agreements = await db
    .from("client_agreements")
    .select("id, organization_id, title, body, version, required_before_first_visit, active")
    .in("organization_id", [...new Set(rows.map((r) => r.organization_id))])
    .eq("active", true)
    .eq("required_before_first_visit", true);
  if (agreementsNotSetUp(agreements.error)) return {};
  if (agreements.error) throw readRefused(agreements.error, "loadUnsignedRequired");
  if (!agreements.data?.length) return {};

  const signed = await db
    .from("agreement_signatures")
    .select("client_id, agreement_id, version")
    .in(
      "client_id",
      rows.map((r) => r.id),
    )
    .in(
      "agreement_id",
      agreements.data.map((a: any) => a.id),
    );
  // A failed read must not read as "nobody has signed".
  if (signed.error) throw readRefused(signed.error, "loadUnsignedRequired");

  const out: Record<string, string[]> = {};
  for (const client of rows) {
    const missing = unsigned(
      agreements.data
        .filter((a: any) => a.organization_id === client.organization_id)
        .map(toAgreement),
      (signed.data ?? [])
        .filter((s: any) => s.client_id === client.id)
        .map((s: any) => ({ agreementId: s.agreement_id, version: s.version })),
    );
    if (missing.length) out[client.id] = missing.map((a) => a.title);
  }
  return out;
}
