import { useTranslation } from "react-i18next";

/**
 * What "Bill an add-on" shows when it has no price list to offer.
 *
 * Three different reasons leave the list empty, and each needs its own
 * answer (#1315):
 *   - still loading: nothing, so no sentence is shown that may turn out false;
 *   - the read failed, or the phone is offline: the price list is not
 *     available. The price list is deliberately not persisted to the device
 *     (see read-cache-policy), so offline it is empty even when the office has
 *     a full catalog;
 *   - loaded and empty while online: the office really has set none up.
 * Saying "none are set up" for the first two sends the tech to the office about
 * a setting that is already correct.
 */
export function AddonEmptyNote({
  pending,
  failed,
  online,
}: {
  pending: boolean;
  failed: boolean;
  online: boolean;
}) {
  const { t } = useTranslation();
  if (pending && online && !failed) return null;
  const unavailable = failed || !online;
  return (
    <div className="rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
      {unavailable ? t("addon.offlineNoList") : t("addon.noneSetUp")}
    </div>
  );
}
