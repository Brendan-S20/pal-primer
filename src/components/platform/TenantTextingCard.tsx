import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { getTenantTexting, type TenantTexting } from "@/lib/platform-tenant-texting.functions";
import { TEXTING_LOAD_FAILED } from "@/lib/admin-load-error";

const fmtDate = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric" })
    : "-";

const STATE_LABEL: Record<TenantTexting["state"], string> = {
  not_added: "Not added",
  needs_details: "Needs details",
  under_review: "Under review",
  needs_attention: "Needs attention",
  active: "Texting on",
};

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 border-b py-2 text-sm last:border-0">
      <span className="shrink-0 text-muted-foreground">{k}</span>
      <span className="min-w-0 break-all text-right font-medium">{v}</span>
    </div>
  );
}

export function TenantTextingCard({ orgId }: { orgId: string }) {
  const fn = useServerFn(getTenantTexting);
  const q = useQuery({
    queryKey: ["platform", "tenant", orgId, "texting"],
    queryFn: () => fn({ data: { organization_id: orgId } }),
    retry: false,
  });
  if (q.isLoading)
    return (
      <Card>
        <CardContent className="pt-(--card-pad) text-sm text-muted-foreground">
          Loading texting details…
        </CardContent>
      </Card>
    );
  if (q.isError && !q.data)
    return (
      <Card>
        <CardContent className="pt-(--card-pad) text-sm text-destructive">
          {TEXTING_LOAD_FAILED}
        </CardContent>
      </Card>
    );
  const d = q.data;
  if (!d)
    return (
      <Card>
        <CardContent className="pt-(--card-pad) text-sm text-muted-foreground">
          No texting details came back for this organization.
        </CardContent>
      </Card>
    );
  const r = d.registration;
  return (
    <Card data-testid="tenant-texting-card">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          Texting <Badge variant="outline">{STATE_LABEL[d.state]}</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <section aria-label="Texting state">
          <Row k="Texting on" v={d.state === "active" ? "Yes" : "No"} />
          <Row k="Managed texting add-on" v={d.addon_held ? "Yes" : "No"} />
          <Row k="From number" v={d.from_number ?? "None"} />
          <Row k="Twilio credentials" v={d.has_credentials ? "Yes" : "No"} />
        </section>
        <section aria-label="Registration">
          <h3 className="mb-1 text-sm font-semibold">Campaign / registration</h3>
          {!r ? (
            <div className="text-sm text-muted-foreground">Not filed</div>
          ) : (
            <>
              <Row k="Status" v={r.status} />
              {r.rejection_reason ? (
                <Row
                  k="Rejection reason"
                  v={`${r.rejection_reason}${r.rejection_code ? ` (${r.rejection_code})` : ""}`}
                />
              ) : null}
              {r.resubmit_deadline ? (
                <Row k="Resubmit by" v={fmtDate(r.resubmit_deadline)} />
              ) : null}
              {r.last_error ? <Row k="Last error" v={r.last_error} /> : null}
              <Row k="Submitted" v={fmtDate(r.submitted_at)} />
              <Row k="Updated" v={fmtDate(r.updated_at)} />
            </>
          )}
        </section>
        <section aria-label="Texts in the last 30 days">
          <h3 className="mb-1 text-sm font-semibold">Texts, last 30 days</h3>
          <Row k="Sent" v={d.sms_30d.sent} />
          <Row k="Failed" v={d.sms_30d.failed} />
        </section>
      </CardContent>
    </Card>
  );
}
