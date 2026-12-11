import { createFileRoute, Link } from "@tanstack/react-router";
import { SettingsLoadGate } from "@/components/settings/SettingsLoadGate";
import { TextingNotLiveText, TextingStateBadge } from "@/components/TextingNotLive";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, queryOptions } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  getAutomationSettings,
  updateAutomationSettings,
} from "@/lib/automation.functions";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { readableError } from "@/lib/readable-error";
import i18n from "@/lib/i18n";
import { pageTitle } from "@/lib/page-title";
import { useClientTexting } from "@/hooks/useClientTexting";
import { SaveStatus, useSaveStatus } from "@/components/SaveStatus";
import { useUnsavedChangesGuard } from "@/hooks/useUnsavedChangesGuard";

const key = ["automation"] as const;

export const Route = createFileRoute("/_authenticated/settings/automation")({
  head: () => ({ meta: [{ title: pageTitle("Automation", "Settings") }] }),
  component: AutomationPage,
});

// A failed load reads the Settings load error, not the app-wide error page
// with the server's own text (#1301).
function AutomationPage() {
  const load = useServerFn(getAutomationSettings);
  const q = useQuery(queryOptions({ queryKey: key, queryFn: () => load() }));
  return (
    <SettingsLoadGate query={q} what="automation settings" fields={4}>
      {(data) => <AutomationForm data={data} refetch={q.refetch} />}
    </SettingsLoadGate>
  );
}

type AutomationData = Awaited<ReturnType<typeof getAutomationSettings>>;

function AutomationForm({ data, refetch }: { data: AutomationData; refetch: () => unknown }) {
  const save = useServerFn(updateAutomationSettings);
  // Until this business has its own texting number, the text-only switches
  // below are a state: drawn off, locked, and badged Coming soon. Their
  // STORED values are untouched: the form state still holds what was loaded
  // and saves it back unchanged, so a business that had a text turned on
  // still has it on the day texting arrives.
  const texting = useClientTexting();
  // The seasonal deep-clean campaign was a card here until the Settings
  // regroup (2026-12-07). It is on Settings → Deep clean now, with the charge
  // it adds; this form no longer sends its fields, so it cannot overwrite them.

  const [autoGen, setAutoGen] = useState(data.auto_generate_visits);
  const [days, setDays] = useState(data.auto_generate_days_ahead);
  const [nOverdue, setNOverdue] = useState<boolean>(data.notify_sms_overdue_invoice ?? true);
  const [nPayFail, setNPayFail] = useState<boolean>(data.notify_sms_payment_failed ?? true);
  const [nVisitRem, setNVisitRem] = useState<boolean>(data.notify_sms_visit_reminder ?? true);
  const [nOnWay, setNOnWay] = useState<boolean>(data.notify_sms_on_my_way ?? true);
  const [nDone, setNDone] = useState<boolean>(data.notify_sms_visit_completed ?? true);
  const [onWayNav, setOnWayNav] = useState<boolean>(data.on_my_way_on_navigate ?? false);
  const [liveTracking, setLiveTracking] = useState<boolean>(data.live_tracking_enabled ?? false);

  useEffect(() => {
    setAutoGen(data.auto_generate_visits);
    setDays(data.auto_generate_days_ahead);
    setNOverdue(data.notify_sms_overdue_invoice ?? true);
    setNPayFail(data.notify_sms_payment_failed ?? true);
    setNVisitRem(data.notify_sms_visit_reminder ?? true);
    setNOnWay(data.notify_sms_on_my_way ?? true);
    setNDone(data.notify_sms_visit_completed ?? true);
    setOnWayNav(data.on_my_way_on_navigate ?? false);
    setLiveTracking(data.live_tracking_enabled ?? false);
  }, [data]);

  // #1122: say where the form stands, and ask before leaving unsaved edits.
  const dirty =
    autoGen !== data.auto_generate_visits ||
    days !== data.auto_generate_days_ahead ||
    nOverdue !== (data.notify_sms_overdue_invoice ?? true) ||
    nPayFail !== (data.notify_sms_payment_failed ?? true) ||
    nVisitRem !== (data.notify_sms_visit_reminder ?? true) ||
    nOnWay !== (data.notify_sms_on_my_way ?? true) ||
    nDone !== (data.notify_sms_visit_completed ?? true) ||
    onWayNav !== (data.on_my_way_on_navigate ?? false) ||
    liveTracking !== (data.live_tracking_enabled ?? false);
  const { saved, markSaved } = useSaveStatus(dirty);
  const { dialog: leaveDialog } = useUnsavedChangesGuard(dirty);

  const mut = useMutation({
    mutationFn: () => {
      // Overdue reminders and the failed-payment steps moved to Invoicing in
      // the Settings regroup. Not sent from here, so this save leaves them as
      // they are (updateAutomationSettings patches only the keys it is given).
      return save({
        data: {
          autoGenerateVisits: autoGen,
          autoGenerateDaysAhead: days,
          notifySmsOverdueInvoice: nOverdue,
          notifySmsPaymentFailed: nPayFail,
          notifySmsVisitReminder: nVisitRem,
          notifySmsOnMyWay: nOnWay,
          notifySmsVisitCompleted: nDone,
          onMyWayOnNavigate: onWayNav,
          liveTrackingEnabled: liveTracking,
        },
      });
    },
    onSuccess: async () => {
      toast.success("Automation settings saved");
      await refetch();
      markSaved();
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold">Automation</h2>
        <p className="text-sm text-muted-foreground">
          These run on their own each night.
        </p>
      </div>

      <Card>
        <CardHeader><CardTitle>Recurring visit generation</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={autoGen} onChange={(e) => setAutoGen(e.target.checked)} />
            Auto-generate visits from active subscriptions nightly
          </label>
          <div className="max-w-xs">
            <Label htmlFor="days">Days ahead to generate</Label>
            <Input
              id="days"
              type="number"
              min={1}
              max={365}
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              disabled={!autoGen}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Client invoicing</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Automatic invoicing, payment terms, the grace period, overdue reminders and what happens
            when a card payment fails all live in <Link to="/settings/invoicing" className="text-primary underline">Settings &rsaquo; Invoicing</Link>.
          </p>
          <Button asChild variant="outline" size="sm">
            <Link to="/settings/invoicing">Open invoicing settings</Link>
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>On my way</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          <label className="flex min-h-11 items-center justify-between gap-3 rounded border px-3 py-2 text-sm">
            <span className="min-w-0">
              Tell the client when a tech taps Navigate
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Once per visit, for today&apos;s stops, with the tech&apos;s first name and the
                arrival window.{" "}
                {texting
                  ? "By text when the client can be texted, otherwise by email."
                  : (
                    <>
                      By email. <TextingNotLiveText />
                    </>
                  )}
              </span>
            </span>
            <input
              type="checkbox"
              className="shrink-0"
              checked={onWayNav}
              onChange={(e) => setOnWayNav(e.target.checked)}
            />
          </label>
          <label className="flex min-h-11 items-center justify-between gap-3 rounded border px-3 py-2 text-sm">
            <span className="min-w-0">
              Include a live map of the tech on the way
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Shares the tech&apos;s approximate location while the app is open, for up to two
                hours. Techs can stop sharing. The link expires and the location is deleted when
                the visit starts.
              </span>
            </span>
            <input
              type="checkbox"
              className="shrink-0"
              checked={liveTracking}
              onChange={(e) => setLiveTracking(e.target.checked)}
            />
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            Text notifications
            {!texting && <TextingStateBadge />}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {texting ? (
              "Turn individual automated texts on or off. A client is texted only once they have agreed to texts and have not replied STOP."
            ) : (
              <>
                <TextingNotLiveText /> Until then, these messages go by email: the
                overdue and declined-card reminders, the day-before reminder, the on-my-way notice
                and the visit-completed note each have their own switch in{" "}
                <Link to="/settings/emails" className="text-primary underline">
                  Settings &rsaquo; Emails
                </Link>
                .
              </>
            )}
          </p>
          {[
            { label: "Overdue invoice reminder", val: nOverdue, set: setNOverdue },
            { label: "Card payment failed alert", val: nPayFail, set: setNPayFail },
            { label: "Day-before visit reminder", val: nVisitRem, set: setNVisitRem },
            { label: '"On my way" text', val: nOnWay, set: setNOnWay },
            { label: "Visit completed confirmation", val: nDone, set: setNDone },
          ].map((row) => (
            <label
              key={row.label}
              className={`flex min-h-11 items-center justify-between gap-2 rounded border px-3 py-2 text-sm ${texting ? "" : "text-muted-foreground"}`}
            >
              <span className="min-w-0">{row.label}</span>
              <input
                type="checkbox"
                className="shrink-0"
                checked={texting ? row.val : false}
                disabled={!texting}
                onChange={(e) => row.set(e.target.checked)}
              />
            </label>
          ))}
        </CardContent>
      </Card>


      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => mut.mutate()} disabled={mut.isPending}>
          {mut.isPending ? "Saving…" : "Save automation settings"}
        </Button>
        <SaveStatus dirty={dirty} saved={saved} />
      </div>
      {leaveDialog}
    </div>
  );
}
