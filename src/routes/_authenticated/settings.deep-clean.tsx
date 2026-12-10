import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { getDeepCleanSettings, updateDeepCleanSettings } from "@/lib/subscriptions.functions";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { readableError } from "@/lib/readable-error";
import { titleHead } from "@/lib/page-title";
import { SettingsLoadGate } from "@/components/settings/SettingsLoadGate";
import { SaveStatus, useSaveStatus } from "@/components/SaveStatus";
import { useUnsavedChangesGuard } from "@/hooks/useUnsavedChangesGuard";

export const Route = createFileRoute("/_authenticated/settings/deep-clean")({
  head: () => titleHead("Deep clean", "Settings"),
  component: DeepCleanSettings,
});

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function DeepCleanSettings() {
  const qc = useQueryClient();
  const getFn = useServerFn(getDeepCleanSettings);
  const updateFn = useServerFn(updateDeepCleanSettings);
  const q = useQuery({ queryKey: ["deep-clean"], queryFn: () => getFn() });

  // Before #945 these started as off, March and October, $49.00, and an
  // effect copied the saved values in once they arrived. Until then (and for
  // good, on a failed load) the form showed those defaults with Save
  // enabled, and Save wrote them over the real surcharge. Now each field is
  // the saved value until the owner changes it, and the form waits for it.
  const [enabledEdit, setEnabled] = useState<boolean | null>(null);
  const [monthsEdit, setMonths] = useState<number[] | null>(null);
  const [dollarsEdit, setDollars] = useState<string | null>(null);
  const enabled = enabledEdit ?? q.data?.enabled ?? false;
  const months = monthsEdit ?? q.data?.months ?? [];
  const dollars = dollarsEdit ?? (q.data ? (q.data.chargeCents / 100).toFixed(2) : "");

  // #1122: say where the form stands, and ask before leaving unsaved edits.
  const sortedKey = (ms: number[]) => [...ms].sort((a, b) => a - b).join(",");
  const dirty =
    !!q.data &&
    (enabled !== q.data.enabled ||
      sortedKey(months) !== sortedKey(q.data.months ?? []) ||
      dollars !== (q.data.chargeCents / 100).toFixed(2));
  const { saved, markSaved } = useSaveStatus(dirty);
  const { dialog: leaveDialog } = useUnsavedChangesGuard(dirty);

  const save = useMutation({
    mutationFn: () =>
      updateFn({
        data: {
          enabled,
          months: [...months].sort((a, b) => a - b),
          chargeCents: Math.round(parseFloat(dollars || "0") * 100),
        },
      }),
    onSuccess: async () => {
      toast.success("Deep-clean pricing saved");
      // The stored values come back first, so the fields never flash the old ones.
      await qc.invalidateQueries({ queryKey: ["deep-clean"] });
      setEnabled(null);
      setMonths(null);
      setDollars(null);
      markSaved();
    },
    onError: (e: any) => toast.error(readableError(e, "Save failed")),
  });

  const toggleMonth = (m: number) =>
    setMonths(months.includes(m) ? months.filter((x) => x !== m) : [...months, m]);

  return (
    <div className="space-y-6">
      {/* Every other Settings sub-page opens with a heading and a line saying
          what the page is for. Two of them dropped the reader straight into a
          card, so navigating the sidebar made the page start in a different
          place depending on which tab you landed on. */}
      <div>
        <h2 className="text-lg font-semibold">Deep clean</h2>
        <p className="text-sm text-muted-foreground">
          An extra visit in the months when yards need more work, and the charge it adds.
        </p>
      </div>
      <Card>
        <CardHeader>
          {/* One card since the Settings regroup (2026-12-07). Automation had
              its own "Seasonal deep-clean campaign" card for the same switch
              and months, with a different description; both wrote the same
              columns. This is the one place now, and it says what the nightly
              run does: an extra visit, billed at the visit price plus this
              charge once it is done (admin_generate_seasonal_deepcleans). */}
          <CardTitle>Seasonal deep-clean campaign</CardTitle>
        </CardHeader>
        <CardContent>
          <SettingsLoadGate query={q} what="deep-clean settings" fields={3}>
            <div className="space-y-6">
              <div className="flex items-center justify-between gap-3 rounded-md border p-3">
                <div className="min-w-0">
                  <div className="font-medium">Add a deep-clean visit each season</div>
                  <div className="text-xs text-muted-foreground">
                    On the 1st of each selected month, every active recurring client gets an extra
                    deep-clean visit. Once it is done, it is billed at the regular visit price plus
                    the charge below.
                  </div>
                </div>
                <Switch
                  className="shrink-0"
                  checked={enabled}
                  onCheckedChange={setEnabled}
                  aria-label="Add a deep-clean visit each season"
                />
              </div>

              <div>
                <Label>Months</Label>
                <div className="mt-2 grid grid-cols-4 gap-2 sm:grid-cols-6">
                  {MONTHS.map((label, idx) => {
                    const m = idx + 1;
                    const active = months.includes(m);
                    return (
                      <button
                        key={m}
                        type="button"
                        onClick={() => toggleMonth(m)}
                        disabled={!enabled}
                        className={`touch:min-h-11 rounded-md border px-2 py-1.5 text-sm transition-colors ${
                          active
                            ? "border-primary bg-primary/10 text-primary font-medium"
                            : "text-muted-foreground hover:bg-muted"
                        } ${!enabled ? "opacity-50" : ""}`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                <div className="mt-1 text-xs text-muted-foreground">
                  Common cadence: March (post-winter thaw) and October (leaf drop).
                </div>
              </div>

              <div className="max-w-xs">
                <Label htmlFor="dc-price">Deep-clean charge, on top of the visit (USD)</Label>
                <div className="mt-1 flex items-center gap-2">
                  <span className="text-muted-foreground">$</span>
                  <Input
                    id="dc-price"
                    type="number"
                    step="0.01"
                    min="0"
                    disabled={!enabled}
                    value={dollars}
                    onChange={(e) => setDollars(e.target.value)}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <Button onClick={() => save.mutate()} disabled={save.isPending}>
                  {save.isPending ? "Saving…" : "Save changes"}
                </Button>
                <SaveStatus dirty={dirty} saved={saved} />
              </div>
            </div>
          </SettingsLoadGate>
        </CardContent>
      </Card>
      {leaveDialog}
    </div>
  );
}
