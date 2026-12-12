import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Mail } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  getFranchiseLocationInviteLink,
  listFranchiseLocationInvites,
  resendFranchiseLocationInvite,
  type FranchiseLocationInvite,
} from "@/lib/franchise-invites.functions";
import { ROLE_LABEL } from "@/lib/provision-location";
import { LoadError } from "@/components/LoadError";
import { readableError } from "@/lib/readable-error";
import i18n from "@/lib/i18n";

// #1105 — the pending invitations at this franchise's locations.
//
// Opening a location shows "Email not sent" and Copy link once, in page
// memory. A reload lost it, and no other screen showed a location's pending
// invitation, so the invitee had no way in. This card lists them again from the
// server. The list carries no links: Copy link asks for one invitation's link
// when it is pressed.

const roleLabel = (role: string) => (ROLE_LABEL as Record<string, string>)[role] ?? role;

const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

export function FranchiseLocationInvites() {
  const qc = useQueryClient();
  const listFn = useServerFn(listFranchiseLocationInvites);
  const linkFn = useServerFn(getFranchiseLocationInviteLink);
  const resendFn = useServerFn(resendFranchiseLocationInvite);
  // Which row is busy, so only its buttons say so.
  const [busy, setBusy] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ["franchise", "location-invites"],
    queryFn: () => listFn(),
  });

  const copy = useMutation({
    mutationFn: (i: FranchiseLocationInvite) =>
      linkFn({ data: { locationId: i.locationId, inviteId: i.id } }),
    onMutate: (i) => setBusy(i.id),
    onSettled: () => setBusy(null),
    onSuccess: ({ link }) =>
      navigator.clipboard.writeText(link).then(
        () => toast.success("Invite link copied"),
        () => toast.error(`Couldn't copy. The link is ${link}`),
      ),
    onError: (e: Error) => {
      toast.error(readableError(e, i18n.t("common.notSaved")));
      qc.invalidateQueries({ queryKey: ["franchise", "location-invites"] });
    },
  });

  const resend = useMutation({
    mutationFn: (i: FranchiseLocationInvite) =>
      resendFn({ data: { locationId: i.locationId, inviteId: i.id } }),
    onMutate: (i) => setBusy(i.id),
    onSettled: () => {
      setBusy(null);
      qc.invalidateQueries({ queryKey: ["franchise", "location-invites"] });
    },
    onSuccess: (r, i) =>
      r.emailSent
        ? toast.success(`Invitation sent again to ${i.email}`)
        : toast.error(
            `We couldn't email ${i.email}. The invitation is renewed; copy its link and send it yourself.`,
          ),
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  const invites = q.data?.invites ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Mail className="h-4 w-4 shrink-0" /> Invitations waiting at your locations
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          People you named when you opened a location who haven&apos;t joined yet. If their email
          didn&apos;t arrive, copy their link and send it yourself, or send the email again.
        </p>
      </CardHeader>
      <CardContent className="text-sm">
        {q.isLoading ? (
          <p className="text-muted-foreground">Loading invitations…</p>
        ) : q.isError && !q.data ? (
          <LoadError what="invitations" onRetry={() => void q.refetch()} retrying={q.isFetching} />
        ) : invites.length === 0 ? (
          <p className="text-muted-foreground">No invitations waiting.</p>
        ) : (
          <ul className="divide-y">
            {invites.map((i) => {
              const rowBusy = busy === i.id;
              return (
                <li
                  key={i.id}
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2"
                >
                  <span className="min-w-0 break-words">
                    {i.email}{" "}
                    <span className="text-muted-foreground">
                      — {roleLabel(i.role)} at {i.locationName}
                    </span>
                    <span
                      className={`block text-xs ${i.expired ? "text-amber-600" : "text-muted-foreground"}`}
                    >
                      {i.expired ? `Expired ${day(i.expiresAt)}` : `Expires ${day(i.expiresAt)}`}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-3">
                    {/* An expired link only shows the invitee an error, so it
                        is not offered; Resend renews it. */}
                    {!i.expired && (
                      <button
                        type="button"
                        className="text-xs underline touch:min-h-11 disabled:opacity-50"
                        disabled={rowBusy}
                        onClick={() => copy.mutate(i)}
                      >
                        Copy link
                      </button>
                    )}
                    <button
                      type="button"
                      className="text-xs underline touch:min-h-11 disabled:opacity-50"
                      disabled={rowBusy}
                      onClick={() => resend.mutate(i)}
                    >
                      {rowBusy && resend.isPending ? "Sending…" : "Resend email"}
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
