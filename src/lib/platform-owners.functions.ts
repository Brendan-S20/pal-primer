import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { OrgsWithoutOwner } from "@/lib/platform-owners";
import { plainOnFailure, OWNERLESS_LOAD_FAILED, accessNotChecked } from "@/lib/admin-load-error";

export const getOrgsWithoutOwner = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<OrgsWithoutOwner> =>
    plainOnFailure("getOrgsWithoutOwner", OWNERLESS_LOAD_FAILED, async () => {
    const { data: isAdmin, error } = await context.supabase.rpc("is_platform_admin", {
      _user_id: context.userId,
    });
    if (error) throw accessNotChecked(error, "platform-owners");
    if (!isAdmin) throw new Error("Forbidden");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { readOrgsWithoutOwner } = await import("@/lib/platform-owners-read.server");
    return readOrgsWithoutOwner(supabaseAdmin);
    }));
