// Beside a groom's pets on its card (#412): whether the van can plug in or
// fill up at the address, and the add-ons booked on this groom, each one a box
// the groomer ticks off. An add-on left unticked is not billed when the groom
// is completed (set_groom_addon_done, 20261109130000). An add-on done on the
// day that was not booked is the field add-on further down the card.

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { readableError } from "@/lib/readable-error";
import { errorTag } from "@/lib/error-tag";
import { Droplet, Plug, Sparkles } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { LoadError } from "@/components/LoadError";
import { getGroomVisitExtras, setGroomAddonDone } from "@/lib/groom-visit-extras.functions";
import type { GroomVisitAddon, GroomVisitExtras as Extras } from "@/lib/groom-visit-extras";
import { runOrQueue } from "@/lib/offline/run-or-queue";
import { isDefinitelyOffline } from "@/lib/offline/connectivity";
import { resolveOfflineUserId } from "@/lib/offline/action-owner";
import {
  forgetQueuedGroomAddon,
  queueGroomAddon,
  queuedGroomAddons,
} from "@/lib/offline/groom-queue";

export function GroomVisitExtras({ visitId, canWrite }: { visitId: string; canWrite: boolean }) {
  const { t } = useTranslation();
  const getFn = useServerFn(getGroomVisitExtras);
  const q = useQuery({
    queryKey: ["groom-visit-extras", visitId],
    queryFn: () => getFn({ data: { visitId } }),
    staleTime: 30_000,
  });
  const extras = q.data;
  const loadFailed = !extras && q.isError;
  // Logged once per failure, not on every render while the query stays failed.
  useEffect(() => {
    if (loadFailed) console.error("groom visit extras failed to load", errorTag(q.error));
  }, [loadFailed, q.error]);
  // A failed load with nothing held is said, with Retry. Drawing nothing reads
  // the same as "no add-ons booked" and the van having nothing (#1314). A
  // null answer from the server (nothing to show) still draws nothing.
  if (loadFailed) {
    return (
      <LoadError
        what="this visit's add-ons"
        onRetry={() => void q.refetch()}
        retrying={q.isFetching}
      />
    );
  }
  if (!extras) return null;

  const { power, water } = extras.van;
  return (
    <div className="space-y-2">
      <section className="min-w-0 rounded-lg border p-2.5 text-sm">
        <p className="text-xs font-medium text-muted-foreground">{t("groom.vanTitle")}</p>
        {power || water ? (
          <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
            {power && (
              <li className="flex min-w-0 items-center gap-1.5">
                <Plug className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden />
                <span className="min-w-0">{t("groom.vanPower")}</span>
              </li>
            )}
            {water && (
              <li className="flex min-w-0 items-center gap-1.5">
                <Droplet className="h-4 w-4 shrink-0 text-sky-600" aria-hidden />
                <span className="min-w-0">{t("groom.vanWater")}</span>
              </li>
            )}
          </ul>
        ) : (
          <p className="mt-1 text-muted-foreground">{t("groom.vanNone")}</p>
        )}
      </section>
      {extras.addons.length > 0 && (
        <AddonList extras={extras} canMark={canWrite && extras.canMark} />
      )}
    </div>
  );
}

function AddonList({ extras, canMark }: { extras: Extras; canMark: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const setFn = useServerFn(setGroomAddonDone);
  const key = ["groom-visit-extras", extras.visitId];
  const label = (a: GroomVisitAddon) => {
    const name = a.name || t("groom.addonFallback");
    return a.quantity > 1 ? t("groom.addonQuantity", { name, count: a.quantity }) : name;
  };
  // Ticks made with no signal wait on this device (#1313). Laid over what the
  // server says, so a queued tick stays ticked through a refetch, a reload or
  // leaving the card, until the replay lands it.
  const [waiting, setWaiting] = useState<ReadonlyMap<string, boolean>>(new Map());
  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      resolveOfflineUserId()
        .then((uid) => queuedGroomAddons(uid, extras.visitId))
        .then((m) => {
          if (!cancelled) setWaiting(m);
        })
        .catch(() => {});
    };
    refresh();
    window.addEventListener("offline-queue-change", refresh);
    return () => {
      cancelled = true;
      window.removeEventListener("offline-queue-change", refresh);
    };
  }, [extras.visitId]);
  const addons = useMemo(
    () =>
      extras.addons.map((a) =>
        waiting.has(a.addonServiceId)
          ? { ...a, done: waiting.get(a.addonServiceId) === true, queued: true }
          : { ...a, queued: false },
      ),
    [extras.addons, waiting],
  );
  const mark = useMutation({
    mutationFn: async (v: { addon: GroomVisitAddon; done: boolean }) => {
      const { visitId } = extras;
      const addonServiceId = v.addon.addonServiceId;
      const r = await runOrQueue({
        online: !isDefinitelyOffline(),
        label: "Groom add-on",
        send: () => setFn({ data: { visitId, addonServiceId, done: v.done } }),
        queue: async () =>
          queueGroomAddon(await resolveOfflineUserId(), visitId, addonServiceId, v.done),
      });
      // Set live: an older tick still waiting must not replay over it.
      if (!r.queued) await forgetQueuedGroomAddon(visitId, addonServiceId);
      return r;
    },
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<Extras | null>(key);
      if (before) {
        qc.setQueryData<Extras>(key, {
          ...before,
          addons: before.addons.map((a) =>
            a.addonServiceId === v.addon.addonServiceId ? { ...a, done: v.done } : a,
          ),
        });
      }
      return { before };
    },
    onSuccess: (r, v) => {
      if (r.queued) {
        toast.success(t("sit.loggedQueued"));
        return;
      }
      const name = label(v.addon);
      toast.success(
        v.done ? t("groom.addonMarkedDone", { name }) : t("groom.addonMarkedNotDone", { name }),
      );
    },
    onError: (e: Error, _v, ctx) => {
      if (ctx?.before) qc.setQueryData(key, ctx.before);
      toast.error(readableError(e, t("common.notSaved")));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });

  return (
    <section className="min-w-0 rounded-lg border p-2.5 text-sm">
      <p className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden />
        <span className="min-w-0">{t("groom.addonsTitle")}</span>
      </p>
      <ul className="mt-1 space-y-1">
        {addons.map((a) => {
          const id = `addon-${extras.visitId}-${a.addonServiceId}`;
          return (
            <li key={a.addonServiceId}>
              <label
                htmlFor={id}
                className={`flex min-h-11 min-w-0 items-center gap-3 rounded-md px-1 ${
                  canMark ? "cursor-pointer" : ""
                }`}
              >
                <Checkbox
                  id={id}
                  checked={a.done}
                  disabled={!canMark || mark.isPending}
                  onCheckedChange={(v) => mark.mutate({ addon: a, done: v === true })}
                />
                <span
                  className={`min-w-0 flex-1 [overflow-wrap:anywhere] ${
                    a.done ? "" : "text-muted-foreground line-through"
                  }`}
                >
                  <bdi>{label(a)}</bdi>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {a.done ? t("groom.addonDone") : t("groom.addonNotDone")}
                  {a.queued ? ` · ${t("sit.queued")}` : ""}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {canMark && <p className="mt-1 text-xs text-muted-foreground">{t("groom.addonsHint")}</p>}
    </section>
  );
}
