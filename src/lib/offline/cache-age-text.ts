import type { TFunction } from "i18next";
import { cacheAgeParts } from "@/lib/offline/read-cache-policy";

/** A saved copy's age in the reader's language ("3 hr ago"), from the
 *  `cacheAge.*` strings. Shared by My schedule and Schedule so the two say a
 *  copy's age the same way. */
export function cacheAgeText(t: TFunction, ageMs: number): string {
  const age = cacheAgeParts(ageMs);
  return "count" in age
    ? t(`cacheAge.${age.unit}`, { count: age.count })
    : t(`cacheAge.${age.unit}`);
}
