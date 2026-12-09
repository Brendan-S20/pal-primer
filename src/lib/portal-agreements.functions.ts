// The portal side of client agreements. The session check first, then the
// service role, and everything scoped to the session's own client.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { signInput, type Agreement, type SignedCopy } from "@/lib/agreements";

async function portalAuth() {
  return import("@/lib/portal-auth.server");
}
async function admin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

export const portalGetAgreements = createServerFn({ method: "GET" })
  .inputValidator((d) => z.object({ token: z.string().uuid() }).parse(d))
  .handler(async ({ data }): Promise<{ unsigned: Agreement[]; signed: SignedCopy[] }> => {
    const { requirePortalSession } = await portalAuth();
    const session = await requirePortalSession(data.token, { readOnly: true });
    const { loadPortalAgreements } = await import("@/lib/portal-agreements.server");
    return loadPortalAgreements(await admin(), session);
  });

export const portalSignAgreement = createServerFn({ method: "POST" })
  .inputValidator((d) => signInput.parse(d))
  .handler(async ({ data }) => {
    const { requirePortalSession } = await portalAuth();
    const session = await requirePortalSession(data.token);
    const { getRequestHeader } = await import("@tanstack/react-start/server");
    const { callerAddress } = await import("@/lib/public-form-guard");
    const { signFromPortal } = await import("@/lib/portal-agreements.server");
    const header = (name: string) => getRequestHeader(name);
    return signFromPortal(await admin(), session, {
      agreementId: data.agreementId,
      version: data.version,
      name: data.name,
      ip: callerAddress(header),
      userAgent: header("user-agent") ?? null,
    });
  });
