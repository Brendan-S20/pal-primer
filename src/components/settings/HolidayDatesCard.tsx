// Settings > Services, for a business that runs pet sitting: the dates a
// sitting visit takes its service's holiday surcharge (holiday_dates,
// migration 20261024080800). These are not closures. Office screen, English.
// A training business sees it too: a lesson series that skips holidays and
// closed days books nothing on these dates (20261102172500, R2-49).

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { readableError } from "@/lib/readable-error";
import i18n from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SettingsLoadGate } from "@/components/settings/SettingsLoadGate";
import { addHoliday, deleteHoliday, listHolidays } from "@/lib/holidays.functions";
import { holidayDateLabel, holidayNightLabel } from "@/lib/stays";

export function HolidayDatesCard({
  canEdit,
  sitting = true,
  training = false,
}: {
  canEdit: boolean;
  /** The business runs pet sitting: the dates price a sitting visit. */
  sitting?: boolean;
  /** The business runs training: a lesson series can skip the dates (R2-49). */
  training?: boolean;
}) {
  const qc = useQueryClient();
  const list = useServerFn(listHolidays);
  const add = useServerFn(addHoliday);
  const del = useServerFn(deleteHoliday);
  const q = useQuery({ queryKey: ["holidays"], queryFn: () => list() });
  const [holidayOn, setHolidayOn] = useState("");
  const [name, setName] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["holidays"] });

  const addMut = useMutation({
    mutationFn: () => add({ data: { holidayOn, name: name || undefined } }),
    onSuccess: () => {
      setHolidayOn("");
      setName("");
      refresh();
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });
  const delMut = useMutation({
    mutationFn: (id: string) => del({ data: { id } }),
    onSuccess: refresh,
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  return (
    <section className="space-y-3 rounded-lg border bg-card p-4 sm:p-5">
      <div className="min-w-0">
        <h3 className="font-semibold">Holiday dates</h3>
        {sitting && (
          <p className="text-sm text-muted-foreground">
            Sitting visits on these dates are charged the service's holiday surcharge. You stay
            open: no sitting visit is skipped or moved. For an overnight,
            the night that starts on the date counts. The night of Dec 24 starts on the 24th.
          </p>
        )}
        {training && (
          <p className="text-sm text-muted-foreground">
            A lesson series set to skip holidays and closed days books no lesson on these dates.
          </p>
        )}
      </div>

      {canEdit && (
        <form
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (holidayOn) addMut.mutate();
          }}
        >
          <div>
            <Label htmlFor="holiday-on">Date</Label>
            <Input
              id="holiday-on"
              type="date"
              value={holidayOn}
              onChange={(e) => setHolidayOn(e.target.value)}
              required
            />
          </div>
          <div className="lg:col-span-2">
            <Label htmlFor="holiday-name">Name</Label>
            <Input
              id="holiday-name"
              placeholder="Christmas Eve"
              maxLength={200}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="flex items-end">
            <Button type="submit" disabled={addMut.isPending || !holidayOn}>
              {addMut.isPending ? "Adding…" : "Add holiday"}
            </Button>
          </div>
        </form>
      )}

      {/* Before #945 "No holiday dates yet." was what this said while the
          dates were loading and after a failed load, which reads as dates
          that were saved being gone. */}
      <SettingsLoadGate query={q} what="holiday dates" fields={1}>
        {(data) =>
          (data?.holidays ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">No holiday dates yet.</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {(data?.holidays ?? []).map((h) => (
                <li
                  key={h.id}
                  className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
                >
                  <div className="min-w-0">
                    <p className="font-medium">
                      {holidayDateLabel(h.holiday_on)}
                      {h.name && (
                        <span className="font-normal text-muted-foreground">
                          {" · "}
                          <bdi>{h.name}</bdi>
                        </span>
                      )}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {holidayNightLabel(h.holiday_on)}
                    </p>
                  </div>
                  {canEdit && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={delMut.isPending}
                      onClick={() => delMut.mutate(h.id)}
                    >
                      Remove
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )
        }
      </SettingsLoadGate>
    </section>
  );
}
