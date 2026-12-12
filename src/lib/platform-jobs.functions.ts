import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { JOB_SOURCES, type JobPage, type JobSource } from "@/lib/platform-jobs";
import { plainOnFailure, PAGE_LOAD_FAILED, accessNotChecked } from "@/lib/admin-load-error";

const input = z.object({
  source: z.enum(JOB_SOURCES.map((s) => s.id) as [JobSource, ...JobSource[]]),
  failuresOnly: z.boolean().default(true),
  page: z.number().int().min(0).max(10_000).default(0),
});

export const getPlatformJobs = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => input.parse(d))
  .handler(async ({ data, context }): Promise<JobPage> =>
    plainOnFailure("getPlatformJobs", PAGE_LOAD_FAILED, async () => {
    const { data: isAdmin, error } = await context.supabase.rpc("is_platform_admin", {
      _user_id: context.userId,
    });
    if (error) throw accessNotChecked(error, "platform-jobs");
    if (!isAdmin) throw new Error("Forbidden");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { readJobs } = await import("@/lib/platform-jobs-read.server");
    return readJobs(supabaseAdmin, data);
    }));
