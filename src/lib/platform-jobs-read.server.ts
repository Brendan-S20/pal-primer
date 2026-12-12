// Reads for Platform > Sends & jobs. Read only. The caller checks
// platform-admin first. Every select names its columns: no message body,
// event payload or conversation text is ever fetched.
import {
  JOB_PAGE_SIZE,
  addressOnly,
  maskPhone,
  safeReason,
  webhookReason,
  type JobPage,
  type JobRow,
  type JobSource,
} from "@/lib/platform-jobs";
import { readRefused } from "@/lib/error-tag";

type Spec = {
  table: string;
  columns: string;
  time: string;
  org: string | null;
  base?: (q: any) => any;
  failures: (q: any) => any;
  row: (r: any) => Omit<JobRow, "id" | "at" | "org">;
};

const SPECS: Record<JobSource, Spec> = {
  email: {
    table: "email_send_log",
    columns: "id, created_at, template_name, recipient_email, status, error_message",
    time: "created_at",
    org: null,
    failures: (q) => q.in("status", ["failed", "dlq", "bounced", "complained", "suppressed"]),
    row: (r) => ({
      what: r.template_name,
      to: addressOnly(r.recipient_email),
      status: r.status,
      why: safeReason(r.error_message),
    }),
  },
  text: {
    table: "messages",
    columns: "id, created_at, organization_id, to_number, status, error",
    time: "created_at",
    org: "organization_id",
    base: (q) => q.eq("direction", "outbound"),
    failures: (q) => q.eq("status", "failed"),
    row: (r) => ({ what: "Text", to: maskPhone(r.to_number), status: r.status, why: safeReason(r.error) }),
  },
  webhook: {
    table: "webhook_deliveries",
    columns: "id, created_at, organization_id, event_type, status, attempts, last_error",
    time: "created_at",
    org: "organization_id",
    failures: (q) => q.or("status.eq.failed,and(status.eq.pending,last_error.not.is.null)"),
    row: (r) => ({
      what: `${r.event_type} (attempts: ${r.attempts})`,
      to: null,
      status: r.status,
      why: webhookReason(r.last_error),
    }),
  },
  stripe: {
    table: "platform_stripe_events",
    columns: "id, received_at, processed_at, type, error",
    time: "received_at",
    org: null,
    failures: (q) => q.not("error", "is", null),
    row: (r) => ({
      what: r.type,
      to: null,
      status: r.error ? "failed" : r.processed_at ? "processed" : "received",
      why: safeReason(r.error),
    }),
  },
  accounting: {
    table: "accounting_sync_log",
    columns: "id, created_at, org_id, entity_type, direction, status, error_code, http_status, message",
    time: "created_at",
    org: "org_id",
    failures: (q) => q.eq("status", "error"),
    row: (r) => ({
      what: `${r.entity_type} ${r.direction}`,
      to: null,
      status: r.status,
      why:
        r.status === "error"
          ? [r.http_status && `HTTP ${r.http_status}`, r.error_code, safeReason(r.message)]
              .filter(Boolean)
              .join(" · ") || null
          : null,
    }),
  },
  routing: {
    table: "routing_runs",
    columns: "id, created_at, organization_id, from_day, to_day, status, error",
    time: "created_at",
    org: "organization_id",
    failures: (q) => q.eq("status", "failed"),
    row: (r) => ({
      what: r.from_day === r.to_day ? `Route ${r.from_day}` : `Route ${r.from_day} to ${r.to_day}`,
      to: null,
      status: r.status,
      why: safeReason(r.error),
    }),
  },
  receptionist: {
    table: "ai_receptionist_logs",
    columns: "id, created_at, organization_id, channel, from_number, error",
    time: "created_at",
    org: "organization_id",
    failures: (q) => q.not("error", "is", null),
    row: (r) => ({
      what: `${r.channel} turn`,
      to: maskPhone(r.from_number),
      status: r.error ? "failed" : "ok",
      why: safeReason(r.error),
    }),
  },
};

export async function readJobs(
  supabaseAdmin: any,
  input: { source: JobSource; failuresOnly: boolean; page: number },
): Promise<JobPage> {
  const spec = SPECS[input.source];
  const from = input.page * JOB_PAGE_SIZE;
  let q = supabaseAdmin.from(spec.table).select(spec.columns, { count: "exact" });
  if (spec.base) q = spec.base(q);
  if (input.failuresOnly) q = spec.failures(q);
  const { data, error, count } = await q
    .order(spec.time, { ascending: false })
    .order("id", { ascending: false })
    .range(from, from + JOB_PAGE_SIZE - 1);
  if (error) throw readRefused(error, "readJobs");
  const raw = (data ?? []) as any[];

  const names = new Map<string, string>();
  const orgIds = spec.org ? Array.from(new Set(raw.map((r) => r[spec.org!]).filter(Boolean))) : [];
  if (orgIds.length) {
    const orgs = await supabaseAdmin.from("organizations").select("id, name").in("id", orgIds);
    if (orgs.error) throw readRefused(orgs.error, "readJobs");
    for (const o of (orgs.data ?? []) as Array<{ id: string; name: string }>) names.set(o.id, o.name);
  }

  return {
    rows: raw.map((r) => ({
      id: String(r.id),
      at: r[spec.time],
      org: spec.org ? (names.get(r[spec.org]) ?? null) : null,
      ...spec.row(r),
    })),
    total: count ?? raw.length,
    page: input.page,
  };
}
