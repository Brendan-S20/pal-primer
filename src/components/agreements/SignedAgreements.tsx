// The client page's record of what this client has signed, each copy as the
// words were on that day, and printable.
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getClientAgreements } from "@/lib/agreements.functions";
import { signedCopyHtml, type SignedCopy } from "@/lib/agreements";
import { formatDay } from "@/lib/format";
import { orgLocalDay } from "@/lib/org-day";
import { useOrgTimezone } from "@/hooks/useOrgToday";

function print(copy: SignedCopy, clientName: string, signedOn: string) {
  const w = window.open("", "_blank", "width=800,height=900");
  if (!w) {
    toast.error("Allow pop-ups to print this copy.");
    return;
  }
  w.document.write(signedCopyHtml(copy, clientName, signedOn));
  w.document.close();
  w.focus();
  w.print();
}

export function SignedAgreements({
  clientId,
  clientName,
}: {
  clientId: string;
  clientName: string;
}) {
  const fn = useServerFn(getClientAgreements);
  const tz = useOrgTimezone();
  const q = useQuery({
    queryKey: ["client-agreements", clientId],
    queryFn: () => fn({ data: { clientId } }),
  });
  if (q.isError && !q.data) {
    return <p className="text-sm text-destructive">Signed agreements could not be loaded.</p>;
  }
  const signed = q.data?.signed ?? [];
  const waiting = q.data?.unsigned ?? [];
  if (!signed.length && !waiting.length) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Agreements</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {waiting.length > 0 && (
          <p className="text-sm text-muted-foreground">
            Waiting for a signature in the client portal: {waiting.map((a) => a.title).join(", ")}
          </p>
        )}
        {signed.map((copy) => {
          const signedOn = formatDay(orgLocalDay(copy.signedAt, tz));
          return (
            <details key={copy.id} className="rounded-md border p-3">
              <summary className="cursor-pointer text-sm">
                <span className="font-medium">{copy.title}</span>
                <span className="text-muted-foreground">
                  {" "}
                  · signed by {copy.signerName} on {signedOn} · version {copy.version}
                </span>
              </summary>
              <p className="mt-3 whitespace-pre-wrap break-words text-sm">{copy.body}</p>
              <Button
                size="sm"
                variant="outline"
                className="mt-3"
                onClick={() => print(copy, clientName, signedOn)}
              >
                Print
              </Button>
            </details>
          );
        })}
      </CardContent>
    </Card>
  );
}
