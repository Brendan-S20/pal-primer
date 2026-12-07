// Settings → Business defaults → Account texts (#1218). Neither function takes
// input: the business is always the caller's own, from requirePermission, and
// manage_settings is the capability recordSmsConsent asks for.
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const getAccountTextConsent = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { requirePermission } = await import("@/lib/authz.server");
    const { orgId } = await requirePermission(context.supabase, context.userId, "manage_settings");
    const { readAccountTextConsent } = await import("@/lib/account-texts.server");
    return readAccountTextConsent(orgId);
  });

export const withdrawSmsConsent = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { requirePermission } = await import("@/lib/authz.server");
    const { orgId } = await requirePermission(context.supabase, context.userId, "manage_settings");
    const { withdrawAccountTextConsent } = await import("@/lib/account-texts.server");
    return withdrawAccountTextConsent(orgId, context.userId);
  });
