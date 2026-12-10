import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileSignature } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { portalGetAgreements, portalSignAgreement } from "@/lib/portal-agreements.functions";
import { SIGNER_NAME_MAX, type Agreement } from "@/lib/agreements";
import { usePortalCtx, usePortalTimezone, fmtDayShort, portalError } from "@/lib/portal-ui";
import { orgLocalDay } from "@/lib/org-day";

/** The business's terms on the portal's Home: what is waiting for a
 *  signature, then what this client has already signed. */
export function AgreementsCard() {
  const { token, verified, contextQ } = usePortalCtx();
  const preview = !!(contextQ.data as { preview?: boolean } | undefined)?.preview;
  const tz = usePortalTimezone();
  const getFn = useServerFn(portalGetAgreements);
  const q = useQuery({
    queryKey: ["portal", token, "agreements"],
    queryFn: () => getFn({ data: { token } }),
    staleTime: 30_000,
    enabled: verified,
  });
  if (q.isError && !q.data) {
    return (
      <p role="alert" className="text-sm text-destructive">
        We couldn't load your agreements. Reload the page to try again.
      </p>
    );
  }
  const waiting = q.data?.unsigned ?? [];
  const signed = q.data?.signed ?? [];
  if (!waiting.length && !signed.length) return null;
  return (
    <section>
      <h2 className="mb-2 flex items-center gap-2 text-lg font-semibold">
        <FileSignature className="h-4 w-4 shrink-0" /> Agreements
      </h2>
      <div className="space-y-3">
        {waiting.map((a) => (
          // Keyed on the version, so new wording starts unticked.
          <SignForm key={`${a.id}:${a.version}`} agreement={a} preview={preview} />
        ))}
        {signed.map((copy) => (
          <details key={copy.id} className="rounded-lg border bg-card p-4 text-sm">
            <summary className="cursor-pointer break-words">
              <span className="font-medium">{copy.title}</span>
              <span className="text-muted-foreground">
                {" "}
                · signed {fmtDayShort(orgLocalDay(copy.signedAt, tz))} as {copy.signerName}
              </span>
            </summary>
            <p className="mt-3 whitespace-pre-wrap break-words">{copy.body}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

function SignForm({ agreement, preview }: { agreement: Agreement; preview: boolean }) {
  const { token } = usePortalCtx();
  const qc = useQueryClient();
  const signFn = useServerFn(portalSignAgreement);
  const [name, setName] = useState("");
  const [agreed, setAgreed] = useState(false);
  const nameId = `sign-name-${agreement.id}`;
  const agreeId = `sign-agree-${agreement.id}`;
  const sign = useMutation({
    mutationFn: () =>
      signFn({
        data: {
          token,
          agreementId: agreement.id,
          version: agreement.version,
          name: name.trim(),
          agreed: true,
        },
      }),
    onSuccess: () => toast.success("Signed. Thank you."),
    onError: (e) => toast.error(portalError(e)),
    // Both ways: a refusal usually means the wording moved under the reader.
    onSettled: () => qc.invalidateQueries({ queryKey: ["portal", token, "agreements"] }),
  });
  return (
    <form
      className="space-y-3 rounded-lg border bg-card p-4"
      onSubmit={(e) => {
        e.preventDefault();
        sign.mutate();
      }}
    >
      <h3 className="break-words font-semibold">{agreement.title}</h3>
      <div
        tabIndex={0}
        className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-md border p-3 text-sm"
      >
        {agreement.body}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={nameId}>Your full name</Label>
        <Input
          id={nameId}
          autoComplete="name"
          maxLength={SIGNER_NAME_MAX}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="flex items-center gap-2">
        <Checkbox id={agreeId} checked={agreed} onCheckedChange={(v) => setAgreed(v === true)} />
        <Label htmlFor={agreeId}>I agree</Label>
      </div>
      <Button
        type="submit"
        disabled={preview || !agreed || name.trim().length < 2 || sign.isPending}
      >
        {sign.isPending ? "Signing…" : "Sign"}
      </Button>
      {preview && (
        <p className="text-xs text-muted-foreground">
          Only the client can sign. This is a preview.
        </p>
      )}
    </form>
  );
}
