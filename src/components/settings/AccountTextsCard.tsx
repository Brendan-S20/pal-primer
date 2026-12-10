import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { readableError } from "@/lib/readable-error";
import i18n from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useConfirmDialog } from "@/components/ConfirmDialog";
import { SettingsLoadGate } from "@/components/settings/SettingsLoadGate";
import { getAccountTextConsent, withdrawSmsConsent } from "@/lib/account-texts.functions";
import { formatPhone } from "@/lib/format";
import { APP_NAME } from "@/lib/scoop";

const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

/** HoundStack's texts to the account holder, and the way to stop them (#1218).
 *  Not the business's texts to its clients, which Settings → Texting runs. */
export function AccountTextsCard() {
  const qc = useQueryClient();
  const getFn = useServerFn(getAccountTextConsent);
  const withdrawFn = useServerFn(withdrawSmsConsent);
  const { confirm, dialog } = useConfirmDialog();
  const q = useQuery({ queryKey: ["account-text-consent"], queryFn: () => getFn() });

  const m = useMutation({
    mutationFn: () => withdrawFn(),
    onSuccess: () => toast.success("Texting consent withdrawn"),
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
    onSettled: () => qc.invalidateQueries({ queryKey: ["account-text-consent"] }),
  });

  async function withdraw() {
    const ok = await confirm({
      title: "Stop account texts?",
      description: `${APP_NAME} will remove this number from account texts. Texts to your clients are not changed. We keep a record of the consent and when you withdrew it.`,
      confirmLabel: "Withdraw consent",
      destructive: true,
    });
    if (ok) m.mutate();
  }

  const c = q.data;
  return (
    <Card>
      {dialog}
      <CardHeader>
        <CardTitle>Account texts from {APP_NAME}</CardTitle>
        <CardDescription>
          Verification codes, security alerts, billing notices and support replies to the account
          holder. These are separate from texts to your clients.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <SettingsLoadGate query={q} what="texting consent" fields={1}>
          {c?.consentedAt ? (
            <>
              <p>
                {formatPhone(c.phone) || c.phone} agreed to these texts on {day(c.consentedAt)}.
              </p>
              <Button variant="outline" onClick={withdraw} disabled={m.isPending}>
                {m.isPending ? "Withdrawing…" : "Withdraw consent and remove number"}
              </Button>
            </>
          ) : (
            <p className="text-muted-foreground">
              No number is signed up for account texts.
              {c?.withdrawnAt ? ` Consent was withdrawn on ${day(c.withdrawnAt)}.` : ""}
            </p>
          )}
        </SettingsLoadGate>
      </CardContent>
    </Card>
  );
}
