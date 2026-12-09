// "Not signed yet", on the client and visit screens. It informs; it blocks
// nothing. Shown to technicians too, so it speaks the device's language.
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useTranslation } from "react-i18next";
import { FileSignature } from "lucide-react";
import { getUnsignedRequired } from "@/lib/agreements.functions";

/** Titles still unsigned, by client id. Empty while loading and on error. */
export function useUnsignedRequired(clientIds: (string | null | undefined)[]) {
  const ids = [...new Set(clientIds.filter((id): id is string => !!id))].sort().slice(0, 200);
  const fn = useServerFn(getUnsignedRequired);
  const q = useQuery({
    queryKey: ["unsigned-agreements", ids],
    queryFn: () => fn({ data: { clientIds: ids } }),
    enabled: ids.length > 0,
    staleTime: 30_000,
  });
  return q.data ?? {};
}

export function UnsignedNotice({ titles }: { titles: string[] | undefined }) {
  const { t } = useTranslation();
  if (!titles?.length) return null;
  return (
    <div
      role="status"
      className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100"
    >
      <FileSignature className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0">
        <p className="font-semibold">{t("agreements.unsigned")}</p>
        <p className="break-words">
          {titles.map((title, i) => (
            <span key={`${i}-${title}`}>
              {i > 0 ? ", " : null}
              <bdi>{title}</bdi>
            </span>
          ))}
        </p>
      </div>
    </div>
  );
}

export function ClientUnsignedNotice({ clientId }: { clientId: string | null | undefined }) {
  const missing = useUnsignedRequired([clientId]);
  return <UnsignedNotice titles={clientId ? missing[clientId] : undefined} />;
}
