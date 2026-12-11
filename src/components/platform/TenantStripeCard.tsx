import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ExternalLink } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { getTenantStripe, type StripeSection } from "@/lib/platform-tenant-stripe.functions";
import { STRIPE_LOAD_FAILED } from "@/lib/admin-load-error";

const fmtDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "-";
const yn = (b: boolean | null | undefined) => (b === null || b === undefined ? "-" : b ? "Yes" : "No");
const money = (cents: number, ccy: string | null) =>
  new Intl.NumberFormat(undefined, { style: "currency", currency: (ccy ?? "usd").toUpperCase() }).format(cents / 100);

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 border-b py-2 text-sm last:border-0">
      <span className="shrink-0 text-muted-foreground">{k}</span>
      <span className="break-all text-right font-medium">{v}</span>
    </div>
  );
}

function Link({ href }: { href: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary underline">
      Open in Stripe <ExternalLink className="h-3 w-3 shrink-0" />
    </a>
  );
}

function Problem({ s }: { s: Extract<StripeSection<unknown>, { state: "error" }> }) {
  return (
    <div className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">
      <div>{s.reason}{s.code ? <span className="ml-1 font-mono text-xs">({s.code})</span> : null}</div>
      {s.id_note ? <div className="mt-1">{s.id_note}</div> : null}
      {s.dashboard_url ? <div className="mt-2 text-foreground"><Link href={s.dashboard_url} /></div> : null}
    </div>
  );
}

export function TenantStripeCard({ orgId }: { orgId: string }) {
  const fn = useServerFn(getTenantStripe);
  const q = useQuery({
    queryKey: ["platform", "tenant", orgId, "stripe"],
    queryFn: () => fn({ data: { organization_id: orgId } }),
    retry: false,
  });
  if (q.isLoading) return <Card><CardContent className="pt-(--card-pad) text-sm text-muted-foreground">Loading Stripe details…</CardContent></Card>;
  if (q.isError) return <Card><CardContent className="pt-(--card-pad) text-sm text-destructive">{STRIPE_LOAD_FAILED}</CardContent></Card>;
  const d = q.data;
  if (!d) return <Card><CardContent className="pt-(--card-pad) text-sm text-muted-foreground">No Stripe details came back for this organization.</CardContent></Card>;
  const s = d.stored;
  const sub = d.subscription;
  const con = d.connect;
  return (
    <Card data-testid="tenant-stripe-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          Stripe <Badge variant="outline">billing key: {d.billing_key_mode}</Badge>
          <Badge variant="outline">connect key: {d.connect_key_mode}</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <section aria-label="Stored billing values">
          <h3 className="mb-1 text-sm font-semibold">Stored on the organization</h3>
          <Row k="Plan status" v={s.plan_status ?? "-"} />
          <Row k="Billing status" v={s.billing_status ?? "-"} />
          <Row k="Billing tier" v={s.billing_tier ?? "-"} />
          <Row k="Comped" v={yn(s.is_comped)} />
          <Row k="Trial ends" v={fmtDate(s.trial_ends_at)} />
          <Row k="Current period end" v={fmtDate(s.current_period_end)} />
          <Row k="Stripe billing ID" v={s.stripe_customer_id ?? "-"} />
          <Row k="Stripe subscription" v={s.stripe_subscription_id ?? "-"} />
        </section>

        <section aria-label="Subscription in Stripe">
          <h3 className="mb-1 text-sm font-semibold">Subscription (live from Stripe)</h3>
          {sub.state === "none" ? (
            <div className="text-sm text-muted-foreground">No subscription on record. This organization has never been billed through Stripe.</div>
          ) : sub.state === "error" ? <Problem s={sub} /> : (
            <>
              {sub.mode_note ? <div className="mb-2 text-sm text-amber-600">{sub.mode_note}</div> : null}
              <Row k="Status" v={sub.live.status} />
              <Row k="Current period end" v={fmtDate(sub.live.current_period_end)} />
              <Row k="Trial end" v={fmtDate(sub.live.trial_end)} />
              <Row k="Cancels at period end" v={yn(sub.live.cancel_at_period_end)} />
              <Row k="Latest invoice" v={sub.live.latest_invoice_status ?? "-"} />
              <Row k="Past due" v={sub.live.amount_past_due_cents > 0 ? money(sub.live.amount_past_due_cents, sub.live.currency) : "None"} />
              <div className="pt-2 text-sm"><Link href={sub.dashboard_url} /></div>
            </>
          )}
          {d.customer.state === "error" ? <div className="mt-2"><Problem s={d.customer} /></div> : null}
        </section>

        <section aria-label="Connect account">
          <h3 className="mb-1 text-sm font-semibold">Their Stripe account (Connect)</h3>
          <Row k="Stored status" v={s.stripe_connect_status ?? "-"} />
          <Row k="Stored charges enabled" v={yn(s.stripe_connect_charges_enabled)} />
          <Row k="Connected" v={fmtDate(s.stripe_connect_connected_at)} />
          <Row k="Merchant region" v={s.stripe_merchant_region ?? "-"} />
          {con.state === "none" ? (
            <div className="pt-2 text-sm text-muted-foreground">This organization has not connected a Stripe account.</div>
          ) : con.state === "error" ? <div className="pt-2"><Problem s={con} /></div> : (
            <>
              {con.mode_note ? <div className="my-2 text-sm text-amber-600">{con.mode_note}</div> : null}
              <Row k="Account" v={con.live.id} />
              <Row k="Charges enabled" v={yn(con.live.charges_enabled)} />
              <Row k="Payouts enabled" v={yn(con.live.payouts_enabled)} />
              <Row k="Details submitted" v={yn(con.live.details_submitted)} />
              <Row k="Disabled reason" v={con.live.disabled_reason ?? "None"} />
              <Row k="Requirements due" v={con.live.requirements_due.length ? con.live.requirements_due.join(", ") : "None"} />
              <div className="pt-2 text-sm"><Link href={con.dashboard_url} /></div>
            </>
          )}
        </section>
      </CardContent>
    </Card>
  );
}
