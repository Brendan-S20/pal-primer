// Settings > Services, for a business that runs pet sitting (the page
// renders this card only then): how many days before a stay its deposit
// stays refundable (migration 20261024080900), and whether the nightly
// stay-summary catch sends summaries for stays that ended before it went live
// (migration 20261109170000, #747). The deposit copy is English, as office
// screens are; the catch-up copy is translated (staySummary.* in en, es, ar,
// zh) because Product asked for it in all four.

import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { readableError } from "@/lib/readable-error";
import i18n from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { SettingsLoadGate } from "@/components/settings/SettingsLoadGate";
import { usePermissions } from "@/hooks/useMyRole";
import {
  canSetStaySummaryCatchUp,
  getStayDepositRule,
  setStayDepositRule,
  setStaySummaryCatchUp,
} from "@/lib/stay-deposit.functions";

export function StayDepositCard({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const get = useServerFn(getStayDepositRule);
  const set = useServerFn(setStayDepositRule);
  const q = useQuery({ queryKey: ["stay-deposit-rule"], queryFn: () => get() });
  const data = q.data;
  // Seeded from the saved rule on its first frame, not copied in by an effect
  // after a blank one (#945). Edits are null until the owner types.
  const [daysEdit, setDays] = useState<string | null>(null);
  const days = daysEdit ?? (data ? String(data.refundDays) : "");
  const n = Number(days);
  const invalid = days.trim() === "" || !Number.isInteger(n) || n < 0 || n > 365;

  const save = useMutation({
    mutationFn: () => set({ data: { refundDays: n } }),
    onSuccess: () => {
      toast.success("Deposit rule saved");
      setDays(null);
      qc.invalidateQueries({ queryKey: ["stay-deposit-rule"] });
      qc.invalidateQueries({ queryKey: ["stays"] });
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  return (
    <section className="space-y-3 rounded-lg border bg-card p-4 sm:p-5">
      <div className="min-w-0">
        <h3 className="font-semibold">Stay deposits</h3>
        <p className="text-sm text-muted-foreground">
          A stay canceled at least this many days before it starts gets its deposit back. Canceled
          later, the deposit is kept as a cancellation fee. You can still refund it when you cancel.
          0 refunds up to the first day.
        </p>
      </div>
      {/* Before #945 the days field was drawn empty while the rule loaded and
          stayed empty, with no way to ask again, when the load failed. */}
      <SettingsLoadGate query={q} what="deposit rule" fields={2}>
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!invalid) save.mutate();
          }}
        >
          <div className="min-w-0">
            <Label htmlFor="stay-deposit-days">Refundable until (days before the stay)</Label>
            <Input
              id="stay-deposit-days"
              className="w-32"
              type="number"
              inputMode="numeric"
              min={0}
              max={365}
              step={1}
              value={days}
              disabled={!canEdit}
              onChange={(e) => setDays(e.target.value)}
            />
          </div>
          {canEdit && (
            <Button type="submit" disabled={invalid || save.isPending}>
              {save.isPending ? "Saving…" : "Save"}
            </Button>
          )}
          {invalid && (
            <p className="basis-full text-xs text-destructive">
              Enter a whole number from 0 to 365.
            </p>
          )}
        </form>
        <StaySummaryCatchUp catchUp={data?.summaryCatchUp} />
      </SettingsLoadGate>
    </section>
  );
}

/** The nightly stay-summary catch-up (#747). Off by default: no backlog of
 *  summaries for stays that ended before the catch went live. An owner or
 *  office manager changes it; the server and set_stay_summary_catch_up
 *  refuse anyone else. */
function StaySummaryCatchUp({ catchUp }: { catchUp: boolean | undefined }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { role } = usePermissions();
  const canChange = canSetStaySummaryCatchUp(role);
  const set = useServerFn(setStaySummaryCatchUp);
  const id = useId();
  const save = useMutation({
    mutationFn: (on: boolean) => set({ data: { on } }),
    onSuccess: () => {
      toast.success(t("staySummary.saved"));
      qc.invalidateQueries({ queryKey: ["stay-deposit-rule"] });
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });
  const checked = save.isPending ? save.variables === true : catchUp === true;
  return (
    <div className="space-y-2 border-t pt-3" data-stay-summary-catch-up>
      <div className="min-w-0">
        <h4 className="text-sm font-semibold">{t("staySummary.title")}</h4>
        <p className="text-sm text-muted-foreground">{t("staySummary.description")}</p>
      </div>
      <div className="flex items-start gap-3">
        <Switch
          id={`${id}-catch-up`}
          className="mt-0.5"
          checked={checked}
          disabled={!canChange || catchUp === undefined || save.isPending}
          onCheckedChange={(on) => save.mutate(on)}
          aria-describedby={`${id}-catch-up-help`}
        />
        <div className="min-w-0 flex-1">
          <Label htmlFor={`${id}-catch-up`} className="leading-snug">
            {t("staySummary.catchUpLabel")}
          </Label>
          <p id={`${id}-catch-up-help`} className="text-xs text-muted-foreground">
            {t("staySummary.catchUpHelp")}
            {!canChange && <> {t("staySummary.onlyOwner")}</>}
          </p>
        </div>
      </div>
    </div>
  );
}
