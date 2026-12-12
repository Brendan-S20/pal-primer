// Staff side of client agreements. Every read and write goes through the
// caller's own database session, so row level security answers who may see
// what (20261208210000).
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requirePermission, resolveCaller } from "@/lib/authz.server";
import {
  agreementInput,
  agreementsNotSetUp,
  toAgreement,
  toSignedCopy,
  unsigned,
  type Agreement,
  type SignedCopy,
} from "@/lib/agreements";
import { writeRefused, readRefused } from "@/lib/error-tag";

/** Settings → Agreements. `available: false` until the migration has run. */
export const listAgreements = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<{ available: boolean; agreements: Agreement[] }> => {
    const { orgId } = await requirePermission(context.supabase, context.userId, "manage_settings");
    const { data, error } = await (context.supabase as any)
      .from("client_agreements")
      .select("id, organization_id, title, body, version, required_before_first_visit, active")
      .eq("organization_id", orgId)
      .order("created_at", { ascending: true });
    if (agreementsNotSetUp(error)) return { available: false, agreements: [] };
    if (error) throw readRefused(error, "listAgreements");
    return { available: true, agreements: (data ?? []).map(toAgreement) };
  });

export const saveAgreement = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => agreementInput.parse(d))
  .handler(async ({ data, context }) => {
    const { orgId } = await requirePermission(context.supabase, context.userId, "manage_settings");
    const table = (context.supabase as any).from("client_agreements");
    const row = {
      title: data.title,
      body: data.body,
      required_before_first_visit: data.required,
      active: data.active,
    };
    const query = data.id
      ? table.update(row).eq("id", data.id).eq("organization_id", orgId)
      : table.insert({ ...row, organization_id: orgId });
    const { data: saved, error } = await query.select("id").maybeSingle();
    if (error) throw writeRefused(error, "saveAgreement");
    // An update that matched no row is not a save.
    if (!saved) throw new Error("That agreement could not be saved. Reload and try again.");
    return { id: saved.id as string };
  });

/** One client's signed copies, and what they have yet to sign. */
export const getClientAgreements = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ clientId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }): Promise<{ signed: SignedCopy[]; unsigned: Agreement[] }> => {
    await resolveCaller(context.supabase, context.userId);
    const db = context.supabase as any;
    const none = { signed: [], unsigned: [] };
    const client = await db
      .from("clients")
      .select("organization_id")
      .eq("id", data.clientId)
      .maybeSingle();
    if (client.error) throw readRefused(client.error, "getClientAgreements");
    if (!client.data) return none; // not a client this caller may see
    const [agreements, signed] = await Promise.all([
      db
        .from("client_agreements")
        .select("id, organization_id, title, body, version, required_before_first_visit, active")
        .eq("organization_id", client.data.organization_id)
        .order("created_at", { ascending: true }),
      db
        .from("agreement_signatures")
        .select(
          "id, client_id, agreement_id, version, title, body, body_sha256, signer_name, signed_at",
        )
        .eq("client_id", data.clientId)
        .order("signed_at", { ascending: false }),
    ]);
    for (const r of [agreements, signed]) {
      if (agreementsNotSetUp(r.error)) return none;
      if (r.error) throw readRefused(r.error, "getClientAgreements");
    }
    const copies: SignedCopy[] = (signed.data ?? []).map(toSignedCopy);
    return {
      signed: copies,
      unsigned: unsigned((agreements.data ?? []).map(toAgreement), copies),
    };
  });

/**
 * For the visit screens: of these clients, who has not signed an agreement the
 * business requires before the first visit, and which. Clients the caller may
 * not see are left out.
 */
export const getUnsignedRequired = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ clientIds: z.array(z.string().uuid()).min(1).max(200) }).parse(d),
  )
  .handler(async ({ data, context }): Promise<Record<string, string[]>> => {
    await resolveCaller(context.supabase, context.userId);
    const { loadUnsignedRequired } = await import("@/lib/agreements-read.server");
    return loadUnsignedRequired(context.supabase, data.clientIds);
  });
