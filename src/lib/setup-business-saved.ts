// /setup step 1, reopened right after its own Save (#1259).
//
// Save refreshed step 1's reads without waiting for them, so a step 1 opened
// again on a slow server drew the cached values from BEFORE the save, with
// Save enabled: pressing it wrote them back over the new ones. Two rules:
//
//   - what a save wrote goes into the cache the moment it succeeds, so the
//     step shows it without waiting for (or depending on) the re-read;
//   - Save waits while a step 1 save is still being written, or while any
//     read the step draws from is being fetched.

import { useIsFetching, useIsMutating, type QueryClient } from "@tanstack/react-query";
import { handoffPhone } from "@/lib/phone-handoff";
import type { ServiceLine } from "@/lib/service-lines";

export const SETUP_BUSINESS_SAVE_KEY = ["setup-business-save"] as const;

/** What the save actually sent. A field left out was not written. */
export type SetupBusinessWritten = {
  branding: {
    name?: string;
    contactPhone: string | null;
    contactAddress: string | null;
    country?: string;
    contactEmail?: string | null;
  };
  dispatch: { timezone?: string; workday_start?: string; workday_end?: string };
  lines?: ServiceLine[];
  requireCompletionPhoto?: boolean;
  portalSlug?: string;
};

const defined = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/** Only what is already cached is patched: a read nobody has made stays unmade. */
export function rememberSavedBusiness(qc: QueryClient, w: SetupBusinessWritten): void {
  const { name, contactPhone, contactAddress, country, contactEmail } = w.branding;
  qc.setQueryData<object | null>(["org-branding"], (old) =>
    old
      ? {
          ...old,
          // As the server stores it (updateOrgBranding).
          contact_phone: contactPhone ? handoffPhone(contactPhone) : null,
          contact_address: contactAddress,
          ...defined({ name, country, contact_email: contactEmail }),
        }
      : old,
  );
  qc.setQueryData<{ settings: object | null }>(["dispatch-settings"], (old) =>
    old?.settings ? { ...old, settings: { ...old.settings, ...defined(w.dispatch) } } : old,
  );
  qc.setQueryData<{ organization: object | null }>(["my-org"], (old) =>
    old?.organization
      ? {
          ...old,
          organization: {
            ...old.organization,
            ...defined({
              name,
              country,
              timezone: w.dispatch.timezone,
              portal_slug: w.portalSlug,
              require_completion_photo: w.requireCompletionPhoto,
            }),
          },
        }
      : old,
  );
  const { lines } = w;
  if (lines) {
    qc.setQueryData<object>(["my-org-features"], (old) =>
      old ? { ...old, serviceLines: lines } : old,
    );
  }
}

/** Whether step 1 must hold Save: `saving` is a step 1 save still being
 *  written (this panel's, or one started before it was left and reopened);
 *  `refreshing` is any of its reads on the wire. */
export function useSetupBusinessBusy(): { saving: boolean; refreshing: boolean } {
  const saving = useIsMutating({ mutationKey: SETUP_BUSINESS_SAVE_KEY }) > 0;
  const branding = useIsFetching({ queryKey: ["org-branding"] });
  const dispatch = useIsFetching({ queryKey: ["dispatch-settings"] });
  const org = useIsFetching({ queryKey: ["my-org"] });
  const features = useIsFetching({ queryKey: ["my-org-features"] });
  return { saving, refreshing: branding + dispatch + org + features > 0 };
}
