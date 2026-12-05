// Summary tab (spec 3.1): a 2-column desktop grid. LEFT (operational):
// alerts, visits (next + recent), active services, property snapshot.
// RIGHT (secondary): notes and the compact communication preview.
import { noEmailNotice } from "@/lib/no-email-notice";
import { useQuery } from "@tanstack/react-query";
import { zoneOverridesPrice } from "@/lib/standard-price";
import { TextingNotLiveText } from "@/components/TextingNotLive";
import { useServerFn } from "@tanstack/react-start";
import { AlertTriangle, CalendarClock, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatFrequency, isServiceEnded } from "@/lib/subscription-form";
import { planTitle } from "@/lib/visit-service";
import { computeZoneVisitPrice } from "@/lib/pricing";
import { formatDay, formatDateTime, formatPhone } from "@/lib/format";
import { useOrgTimezone, useOrgToday } from "@/hooks/useOrgToday";
import { bySoonestVisit, nextVisitTime } from "@/lib/next-visit-time";
import { useStartPoints } from "@/hooks/useStartPoints";
import { useClientTexting } from "@/hooks/useClientTexting";
import { listClientMessages } from "@/lib/messages.functions";
import { NotesPanel } from "@/components/client-detail/NotesPanel";
import { MetaChip, SectionLabel, StatusChip } from "@/components/client-detail/primitives";
import { activeDogCount } from "@/lib/pets";


export function SummaryTab({
  client,
  clientId,
  properties,
  subscriptions,
  visits,
  dogs = [],
  zones = [],
  creditCents = null,
  billingClient = null,
  visitsLoading = false,
  dogsLoading = false,
  creditLoading = false,
  canBill,
  onGoToTab,
}: {
  client: any;
  clientId: string;
  properties: any[];
  subscriptions: any[];
  visits: any[];
  dogs?: any[];
  zones?: any[];
  creditCents?: number | null;
  billingClient?: any | null;
  visitsLoading?: boolean;
  dogsLoading?: boolean;
  creditLoading?: boolean;
  canBill: boolean;
  onGoToTab: (tab: string) => void;
}) {
  const today = useOrgToday();
  const tz = useOrgTimezone();
  const texting = useClientTexting();
  const startPoints = useStartPoints();
  const activeProps = properties.filter((p: any) => !p.archived_at);
  // A stay's plans (#411) belong to the stay, which the Services tab lists.
  const activeSubs = subscriptions.filter(
    (s: any) => s.status === "active" && !isServiceEnded(s, today) && !s.stay_id,
  );
  const upcoming = [...visits]
    .filter((v: any) => v.status === "scheduled" && v.scheduled_on >= today)
    .sort(bySoonestVisit(tz, startPoints))[0];
  const upcomingTime = upcoming ? nextVisitTime(upcoming, tz, startPoints) : null;
  const recent = [...visits]
    .filter((v: any) => v.scheduled_on <= today && v.status !== "scheduled")
    .slice(0, 6);

  // Severity-tiered attention area (QA follow-up 4.1). Everything actionable
  // in one place, worst first.
  type Alert = { severity: "critical" | "warning" | "info"; text: string; tab?: string };
  const alerts: Alert[] = [];

  const futureScheduled = new Set(
    visits
      .filter((v: any) => v.status === "scheduled" && v.scheduled_on >= today)
      .map((v: any) => v.subscription_id)
      .filter(Boolean),
  );
  const stuckSubs = activeSubs.filter(
    (s: any) =>
      !futureScheduled.has(s.id) &&
      !(s.started_on && s.started_on > today) &&
      // Completed one-time services legitimately have no future visit.
      !(s.frequency === "one_time" && s.started_on && s.started_on <= today),
  );
  if (!visitsLoading && stuckSubs.length > 0)
    alerts.push({
      severity: "critical",
      text: `${stuckSubs.length} active service${stuckSubs.length === 1 ? " has" : "s have"} no scheduled visits.`,
      tab: "services",
    });

  const prepaidActive = activeSubs.some((s: any) => s.billing_cadence === "prepaid");
  if (canBill && !creditLoading && prepaidActive && (creditCents ?? 0) <= 0)
    alerts.push({
      severity: "critical",
      text: `Prepaid service with a $${(((creditCents ?? 0) as number) / 100).toFixed(2)} credit balance.`,
      tab: "billing",
    });
  if (client.autopay_paused)
    alerts.push({ severity: "critical", text: "Autopay is paused after repeated failures.", tab: "billing" });

  {
    const noEmail = noEmailNotice({
      emailOptOut: client.email_opt_out,
      primaryEmail: client.primary_email,
      activeServiceCount: activeSubs.length,
    });
    if (noEmail) alerts.push({ severity: "info", text: noEmail });
  }
  // Only a warning once this business can text: until then a missing phone
  // number stops no text from going, because none go.
  if (texting && client.sms_opt_out === false && !client.primary_phone)
    alerts.push({
      severity: "warning",
      text: "SMS notifications are enabled but there's no phone number on file.",
    });
  if (canBill && billingClient && !billingClient.default_payment_method_id)
    alerts.push({ severity: "warning", text: "No payment method on file.", tab: "billing" });

  // Price far below the zone's weekly baseline is suspicious even before
  // frequency multipliers (which only raise the reference).
  for (const sub of activeSubs) {
    const zone = zones.find((z: any) => z.id === sub.zone_id);
    // A zone with no price of its own (#860) has no zone baseline to fall
    // below; the plan is measured against the standard price elsewhere.
    if (!zone || !sub.price_cents || !zoneOverridesPrice(zone)) continue;
    // Area charge included (QA round 8): omitting boundaryAreaSqm made the
    // baseline too low for per-acre/per-sqft zones, so underpricing alerts
    // under-fired exactly where the price gap is biggest.
    const subProperty = properties.find((p: any) => p.id === sub.property_id);
    const ref = computeZoneVisitPrice(
      {
        base_price_cents: zone.base_price_cents,
        per_dog_addl_cents: zone.per_dog_addl_cents,
        pricing_mode: (zone.pricing_mode ?? "flat") as "flat" | "per_sqft" | "per_acre",
        price_per_sqft_cents: Number(zone.price_per_sqft_cents ?? 0),
        price_per_acre_cents: zone.price_per_acre_cents,
        area_min_charge_cents: zone.area_min_charge_cents,
        area_max_charge_cents: zone.area_max_charge_cents,
      },
      {
        dogCount: sub.dog_count ?? 1,
        boundaryAreaSqm: subProperty?.boundary_area_sqm
          ? Number(subProperty.boundary_area_sqm)
          : null,
      },
    ).perVisitCents;
    if (ref > 0 && sub.price_cents < ref * 0.5) {
      alerts.push({
        severity: "warning",
        text: `A service is priced $${(sub.price_cents / 100).toFixed(2)} per visit, ${Math.round((1 - sub.price_cents / ref) * 100)}% below the ${zone.name} zone baseline.`,
        tab: "services",
      });
      break;
    }
  }

  const activeDogTotal = activeDogCount(dogs);
  const billedDogs = Math.max(
    0,
    ...activeSubs
      .filter((s: any) => s.account_type === "residential" && !s.stay_id)
      .map((s: any) => s.dog_count ?? 0),
  );
  // Says the number, because the Clients list, a quote and My Day all count
  // these dogs from the plan until there are records (propertyDogTally, #429).
  // #1020: not while the dogs query is still pending, when the list is empty
  // only because nothing has arrived yet.
  if (!dogsLoading && billedDogs > 0 && activeDogTotal === 0)
    alerts.push({
      severity: "warning",
      text: `Services bill for ${billedDogs} ${billedDogs === 1 ? "dog" : "dogs"}, but no dog is on file. Every screen counts ${billedDogs} from the plan until the dogs are added on Properties.`,
      tab: "properties",
    });

  // The arrival window lives on the service (UX round 4); legacy property
  // windows still count so migrated clients aren't nagged.
  if (
    activeSubs.length > 0 &&
    activeSubs.every((s: any) => !s.earliest_time && !s.latest_time) &&
    activeProps.every((p: any) => !p.earliest_service_time && !p.latest_service_time)
  )
    alerts.push({ severity: "info", text: "No arrival window configured (visits can happen anytime).", tab: "services" });
  // The boundary only prices and times a pet waste visit (#768, #1188), so a
  // property is nagged only when an active plan on it is pet waste. A plan
  // with no service row is a legacy zone-priced plan, which is pet waste (the
  // same reading ServicesTab uses); a plan with no property counts everywhere.
  type PlanLine = {
    property_id?: string | null;
    services?: { service_line?: string | null } | null;
  };
  const isPetWastePlan = (s: PlanLine) =>
    !s.services?.service_line || s.services.service_line === "pet_waste";
  const petWasteOn = (propertyId: string) =>
    (activeSubs as PlanLine[]).some(
      (s) => (!s.property_id || s.property_id === propertyId) && isPetWastePlan(s),
    );
  if (activeProps.some((p: { id: string; boundary?: unknown }) => !p.boundary && petWasteOn(p.id)))
    alerts.push({
      severity: "info",
      text: "A property has no boundary drawn, so property size and time estimates are incomplete.",
      tab: "properties",
    });
  if (client.sms_opt_out) alerts.push({ severity: "info", text: "Client has opted out of SMS." });
  if ((client.churn_score ?? 0) >= 60)
    alerts.push({ severity: "info", text: "High churn risk score." });

  const order = { critical: 0, warning: 1, info: 2 } as const;
  alerts.sort((a, b) => order[a.severity] - order[b.severity]);

  return (
    <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
      {/* MEASURED 2026-08-19: both of these columns were laid out 569px wide in
          a 360px viewport, which is what made the page 585px and pushed seven
          controls off the side. A grid item's `min-width` is `auto`, so a
          column will not shrink below its content's min-content width — the
          same fault CLAUDE.md describes for flex items, on a grid, where the
          repo's static parser deliberately does not look ("Deliberately silent
          on … grids"). `min-w-0` is what lets them shrink. */}
      <div className="min-w-0 space-y-6">
        {alerts.length > 0 && (
          <section className="rounded-lg border p-4">
            <h2 className="flex items-center gap-1.5 text-sm font-medium">
              <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" /> Needs attention
            </h2>
            <ul className="mt-2 space-y-1.5 text-sm">
              {alerts.map((a) => (
                <li key={a.text} className="flex items-start gap-2">
                  <StatusChip
                    status={a.severity === "critical" ? "overdue" : a.severity === "warning" ? "warning" : "scheduled"}
                    label={a.severity === "critical" ? "Critical" : a.severity === "warning" ? "Warning" : "Info"}
                    className="mt-0.5 shrink-0"
                  />
                  <span>
                    {a.text}
                    {a.tab && (
                      <button
                        type="button"
                        onClick={() => onGoToTab(a.tab!)}
                        // 20.0px measured, and the awkward one: this link
                        // sits INSIDE a sentence, so a min-height would push
                        // the line apart and make the prose look broken. The
                        // padding grows the hit area and the negative margin
                        // takes the growth back out of the layout, so the
                        // sentence renders exactly as before and a thumb still
                        // gets 44px.
                        className="ml-1.5 inline-block py-3 -my-3 text-primary underline underline-offset-2 hover:no-underline"
                      >
                        Review
                      </button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Visits */}
        <section className="rounded-lg border bg-card shadow-sm p-5">
          <h2 className="text-sm font-medium">Visits</h2>
          <div className="mt-2 rounded-md border bg-muted/20 p-3 text-sm">
            <SectionLabel className="flex items-center gap-1.5">
              <CalendarClock className="h-3.5 w-3.5 shrink-0" /> Next visit
            </SectionLabel>
            {visitsLoading ? (
              // #1020: "Nothing scheduled" is a claim; it waits for the visits.
              <div className="mt-1 h-5 w-40 animate-pulse rounded bg-muted" aria-busy="true">
                <span className="sr-only">Loading visits</span>
              </div>
            ) : upcoming ? (
              <div className="mt-1">
                {formatDay(upcoming.scheduled_on)}
                {upcomingTime && `, ${upcomingTime}`}
                {upcoming.properties?.street && (
                  <span className="text-muted-foreground"> at {upcoming.properties.street}</span>
                )}
                {upcoming.staff?.display_name && (
                  <span className="text-muted-foreground"> · {upcoming.staff.display_name}</span>
                )}
                {/* With the start points still out, the missing time may only
                    be a hidden ETA, so the line says nothing about it yet. */}
                {!upcomingTime && startPoints && (
                  <span className="text-muted-foreground"> · No time set</span>
                )}
              </div>
            ) : (
              <div className="mt-1 text-muted-foreground">Nothing scheduled.</div>
            )}
          </div>
          <ul className="mt-3 space-y-1.5 text-sm">
            {recent.map((v: any) => (
              <li key={v.id} className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">
                  {formatDay(v.scheduled_on)}
                  {v.properties?.street ? ` · ${v.properties.street}` : ""}
                </span>
                <StatusChip status={v.status} />
              </li>
            ))}
            {recent.length === 0 && !visitsLoading && (
              <li className="text-sm text-muted-foreground">No past visits yet.</li>
            )}
          </ul>
          <button
            type="button"
            onClick={() => onGoToTab("visits")}
            // 16.0px measured: a bare text button is only as tall as its
            // text. `inline-flex` + a minimum gives it a real hit area without
            // changing where the words sit.
            className="mt-2 inline-flex min-h-11 items-center text-xs text-primary hover:underline"
          >
            View all visits
          </button>
        </section>

        {/* Active services */}
        <section className="rounded-lg border bg-card shadow-sm p-5">
          <h2 className="text-sm font-medium">Active services</h2>
          <ul className="mt-2 space-y-1.5 text-sm">
            {activeSubs.map((s: any) => {
              const street = properties.find((p: any) => p.id === s.property_id)?.street;
              return (
                // #862: the row read "Weekly $20.00" and never said WHICH
                // service. It names the plan the way the Services tab does
                // (planTitle), with the cadence and street under it.
                <li key={s.id} className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="break-words font-medium">{planTitle(s.frequency, s.services)}</p>
                    <p className="break-words text-xs text-muted-foreground">
                      {formatFrequency(s)}
                      {street && <> at {street}</>}
                    </p>
                  </div>
                  <span className="shrink-0 whitespace-nowrap font-medium">
                    ${(s.price_cents / 100).toFixed(2)}
                  </span>
                </li>
              );
            })}
            {activeSubs.length === 0 && (
              <li className="text-sm text-muted-foreground">No active services.</li>
            )}
          </ul>
          <button
            type="button"
            onClick={() => onGoToTab("services")}
            // 16.0px measured: a bare text button is only as tall as its
            // text. `inline-flex` + a minimum gives it a real hit area without
            // changing where the words sit.
            className="mt-2 inline-flex min-h-11 items-center text-xs text-primary hover:underline"
          >
            Manage services
          </button>
        </section>

        {/* Properties snapshot */}
        <section className="rounded-lg border bg-card shadow-sm p-5">
          <h2 className="text-sm font-medium">Properties</h2>
          <ul className="mt-2 space-y-1.5 text-sm">
            {activeProps.map((p: any) => (
              <li key={p.id} className="flex items-center justify-between gap-2">
                <span className="truncate">
                  {p.street}, {p.city}
                </span>
                <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                  <MetaChip>{p.boundary ? "Boundary" : "No boundary"}</MetaChip>
                  {p.gate_code && <span>Gate {p.gate_code}</span>}
                </span>
              </li>
            ))}
            {activeProps.length === 0 && (
              <li className="text-sm text-muted-foreground">No properties yet.</li>
            )}
          </ul>
          <button
            type="button"
            onClick={() => onGoToTab("properties")}
            // 16.0px measured: a bare text button is only as tall as its
            // text. `inline-flex` + a minimum gives it a real hit area without
            // changing where the words sit.
            className="mt-2 inline-flex min-h-11 items-center text-xs text-primary hover:underline"
          >
            View properties
          </button>
        </section>
      </div>

      {/* RIGHT: secondary */}
      <div className="min-w-0 space-y-6">
        <NotesPanel clientId={clientId} />
        <CommunicationCard client={client} onGoToTab={onGoToTab} />
      </div>
    </div>
  );
}

// Compact preview only (QA follow-up 2.1): the full thread, portal panel,
// reviews, and referrals live on the Communication tab.
function CommunicationCard({ client, onGoToTab }: { client: any; onGoToTab: (t: string) => void }) {
  const listFn = useServerFn(listClientMessages);
  const { data } = useQuery({
    queryKey: ["client-messages", client.id],
    queryFn: () => listFn({ data: { clientId: client.id } }),
  });
  const messages: any[] = (data as any)?.messages ?? [];
  const last = messages[messages.length - 1];
  const texting = useClientTexting();

  return (
    <section className="rounded-lg border bg-card shadow-sm p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-sm font-medium">
          <MessageSquare className="h-4 w-4 text-muted-foreground shrink-0" /> Communication
        </h2>
        {texting && (
          <Button size="sm" variant="outline" onClick={() => onGoToTab("communication")}>
            Message
          </Button>
        )}
      </div>
      {last ? (
        <div className="mt-2 text-sm">
          <p className="truncate text-muted-foreground">
            {last.direction === "inbound" ? "From client: " : "Sent: "}
            {last.body}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Last contact {formatDateTime(last.created_at)}
            {client.primary_phone ? ` · ${formatPhone(client.primary_phone)}` : ""}
          </p>
        </div>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">
          No messages yet.
          {!texting ? (
            <>
              {" "}
              <TextingNotLiveText />
            </>
          ) : client.primary_phone
              ? ""
              : " Add a phone number to text this client."}
        </p>
      )}
    </section>
  );
}
