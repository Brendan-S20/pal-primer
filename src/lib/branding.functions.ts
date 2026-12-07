import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requirePermission } from "@/lib/authz.server";
import { ORG_LOGO_BUCKET } from "@/lib/org-logo";

/**
 * Can this database take a logo file yet? The bucket arrives with a migration
 * that is applied by hand, so until it is there the Branding page offers the
 * web-address box instead of an upload that would fail.
 */
export const getLogoUpload = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { orgId } = await requirePermission(context.supabase, context.userId, "manage_settings");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.storage.getBucket(ORG_LOGO_BUCKET);
    // A private bucket would store a logo nobody outside could see.
    return { available: !error && data?.public === true, orgId };
  });
