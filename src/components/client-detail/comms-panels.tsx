// Communication panels for the client detail page: SMS composer, review
// request / referral code, and the portal-access panel. Moved verbatim from
// the route file during the client-detail refactor (Stage 2) so the page
// itself stays a thin shell.
import { linkUrl } from "@/lib/app-origin";
import { TextingNotLiveText, TextingStateBadge } from "@/components/TextingNotLive";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { readableError } from "@/lib/readable-error";
import i18n from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { getMyOrg } from "@/lib/org.functions";
import { regeneratePortalLink, readPortalVerificationCode } from "@/lib/clients.functions";
import { sendReviewRequest, applyReferralCode } from "@/lib/reviews.functions";
import { sendSmsToClient, listClientMessages } from "@/lib/messages.functions";
import { formatDay } from "@/lib/format";
import { useConfirmDialog } from "@/components/ConfirmDialog";
import { humanizeEnum } from "@/lib/humanize";
import { useClientTexting } from "@/hooks/useClientTexting";
import { TEXTING_NOT_LIVE_TAIL } from "@/lib/client-texting";

export function MessageComposer({ client, bare = false }: { client: any; bare?: boolean }) {
  const qc = useQueryClient();
  const listFn = useServerFn(listClientMessages);
  const sendFn = useServerFn(sendSmsToClient);
  const [body, setBody] = useState("");
  // Composer collapses to a single line until focused (spec 3.4).
  const [composerFocused, setComposerFocused] = useState(false);
  // Until this business has its own texting number the composer is a state,
  // not a Send button that answers with an error. The thread above it, any
  // history there is, stays readable.
  const texting = useClientTexting();

  const messagesQ = useQuery({
    queryKey: ["client-messages", client.id],
    queryFn: () => listFn({ data: { clientId: client.id } }),
  });
  const messages: any[] = (messagesQ.data as any)?.messages ?? [];

  const sendMut = useMutation({
    mutationFn: () => sendFn({ data: { clientId: client.id, body: body.trim() } }),
    onSuccess: () => {
      setBody("");
      toast.success("Message sent");
      qc.invalidateQueries({ queryKey: ["client-messages", client.id] });
      qc.invalidateQueries({ queryKey: ["message-threads"] });
    },
    onError: (e) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  const noPhone = !client.primary_phone;
  const cannotSend = !texting || noPhone;
  const shown = bare ? messages : messages.slice(-6);
  const Wrapper = bare ? "div" : "section";
  return (
    <Wrapper className={bare ? "" : "rounded-lg border bg-card shadow-sm p-5"}>
      {/* Bare, it sits under the Communication tab's own heading, which
          carries the Coming soon badge; here it carries its own. */}
      {!bare && (
        <h2 className="flex flex-wrap items-center gap-2 text-sm font-medium">
          Messages
          {!texting && <TextingStateBadge />}
        </h2>
      )}
      {messages.length > 0 && (
        <ul className={`mt-3 space-y-2 overflow-y-auto ${bare ? "max-h-96" : "max-h-48"}`}>
          {shown.map((m) => (
            <li
              key={m.id}
              className={`rounded-md px-3 py-2 text-sm ${m.direction === "outbound" ? "bg-primary/10" : "bg-muted"}`}
            >
              <div className="text-xs uppercase text-foreground/70">
                {m.direction === "outbound" ? "Sent" : "Received"}
                {/* BUG-4: raw delivery enums ("delivery_failed") reached users. */}
                {m.status ? ` · ${humanizeEnum(m.status)}` : ""}
              </div>
              {m.body}
            </li>
          ))}
        </ul>
      )}
      <form
        className="mt-3 space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (body.trim()) sendMut.mutate();
        }}
      >
        <Textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onFocus={() => setComposerFocused(true)}
          onBlur={() => setComposerFocused(false)}
          rows={composerFocused || body ? 3 : 1}
          maxLength={1500}
          placeholder={
            !texting
              ? "Write a message…"
              : noPhone
              ? "Add a phone number to this client to send SMS."
              : messages.length === 0
                ? "Send the first message to this client…"
                : "Write a reply…"
          }
          disabled={cannotSend}
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          {texting ? (
            <span className="text-xs text-muted-foreground">
              Sends an SMS from your business number.
            </span>
          ) : (
            <span className="min-w-0 text-xs text-muted-foreground">
              <TextingNotLiveText tail={TEXTING_NOT_LIVE_TAIL} />
            </span>
          )}
          <Button
            type="submit"
            size="sm"
            className="touch:min-h-11"
            disabled={cannotSend || !body.trim() || sendMut.isPending}
          >
            {sendMut.isPending ? "Sending…" : "Send message"}
          </Button>
        </div>
      </form>
    </Wrapper>
  );
}

export function ReviewsReferralPanel({ client }: { client: any }) {
  const qc = useQueryClient();
  const sendReview = useServerFn(sendReviewRequest);
  const applyRef = useServerFn(applyReferralCode);
  const [code, setCode] = useState("");
  // The request goes by text when the business can text this client, and by
  // email otherwise (sendReviewRequest). This button said "Send review SMS"
  // and was locked whenever there was no phone, which was the one case the
  // email was for.
  const texting = useClientTexting();
  const canEmail = Boolean(client.primary_email) && !client.email_opt_out;
  const canText = texting && Boolean(client.primary_phone) && !client.sms_opt_out;
  const canAsk = canEmail || canText;

  const askMut = useMutation({
    mutationFn: (force: boolean) => sendReview({ data: { clientId: client.id, force } }),
    onSuccess: () => {
      toast.success("Review request sent");
      qc.invalidateQueries({ queryKey: ["client", client.id] });
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  const applyMut = useMutation({
    mutationFn: () => applyRef({ data: { clientId: client.id, code: code.trim() } }),
    onSuccess: (r) => {
      toast.success(
        `Referral applied: $${(r.reward_cents / 100).toFixed(2)} credited to both accounts`,
      );
      setCode("");
      qc.invalidateQueries({ queryKey: ["client", client.id] });
      qc.invalidateQueries({ queryKey: ["credit", client.id] });
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  const copy = (text: string, label: string) => {
    navigator.clipboard.writeText(text).then(
      () => toast.success(`${label} copied`),
      () => toast.error("Copy failed"),
    );
  };

  const alreadyAsked = client.review_asked_at ? formatDay(client.review_asked_at) : null;

  return (
    <section className="rounded-lg border bg-card shadow-sm p-5">
      <h2 className="text-sm font-medium">Reviews & referrals</h2>

      <div className="mt-3 grid gap-4 md:grid-cols-2">
        <div className="space-y-2">
          <div className="text-xs font-medium text-muted-foreground">Referral code</div>
          <div className="flex items-center gap-2">
            <code className="rounded bg-muted px-2 py-1 font-mono text-sm">
              {client.referral_code ?? "-"}
            </code>
            {client.referral_code && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => copy(client.referral_code, "Code")}
              >
                Copy
              </Button>
            )}
          </div>
          {client.referred_by_client_id && (
            <p className="text-xs text-muted-foreground">
              Referred by another client on{" "}
              {client.referral_applied_at ? formatDay(client.referral_applied_at) : "-"}
            </p>
          )}
          {!client.referred_by_client_id && (
            /* The heading above is this client's OWN code, to hand out. This
               field takes SOMEBODY ELSE'S — the two are opposite directions
               under one heading, and the only thing that said so was a
               placeholder, which disappears the moment anyone types. A
               placeholder is not a label. */
            <form
              className="flex flex-wrap items-end gap-2 pt-1"
              onSubmit={(e) => {
                e.preventDefault();
                if (code.trim()) applyMut.mutate();
              }}
            >
              <div className="min-w-0 flex-1">
                <Label htmlFor="redeem-referral-code" className="text-xs text-muted-foreground">
                  Referred by another client? Enter their code
                </Label>
                <Input
                  id="redeem-referral-code"
                  placeholder="e.g. HOUND-4KQ2"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  className="mt-1 h-8 w-full max-w-[220px] touch:min-h-11"
                />
              </div>
              <Button
                type="submit"
                size="sm"
                variant="outline"
                className="touch:min-h-11"
                disabled={applyMut.isPending}
              >
                Apply
              </Button>
            </form>
          )}
        </div>

        <div className="space-y-2">
          <div className="text-xs font-medium text-muted-foreground">Review request</div>
          {alreadyAsked ? (
            <p className="text-xs text-muted-foreground">Last asked {alreadyAsked}</p>
          ) : (
            <p className="text-xs text-muted-foreground">Not yet asked.</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              className="touch:min-h-11"
              onClick={() => askMut.mutate(false)}
              disabled={askMut.isPending || !canAsk}
            >
              Send review request
            </Button>
            {alreadyAsked && (
              <Button
                size="sm"
                variant="outline"
                className="touch:min-h-11"
                onClick={() => askMut.mutate(true)}
                disabled={askMut.isPending || !canAsk}
              >
                Send anyway
              </Button>
            )}
          </div>
          {!texting && (
            <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <TextingStateBadge />
              <span className="min-w-0">
                <TextingNotLiveText tail="Until then, review requests go by email." />
              </span>
            </p>
          )}
          {!canAsk && (
            <p className="text-xs text-amber-600">
              {texting
                ? "This client has no email or phone they can be reached on."
                : !client.primary_email
                  ? "No email address on file."
                  : "Client opted out of email."}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

export function PortalLinkPanel({
  clientId,
  portalToken,
}: {
  clientId: string;
  portalToken: string;
}) {
  const qc = useQueryClient();
  const { confirm, dialog } = useConfirmDialog();
  const [token, setToken] = useState(portalToken);
  const [code, setCode] = useState<string | null>(null);
  const regenFn = useServerFn(regeneratePortalLink);
  const readCodeFn = useServerFn(readPortalVerificationCode);
  const orgFn = useServerFn(getMyOrg);
  const { data: orgData } = useQuery({
    queryKey: ["my-org"],
    queryFn: () => orgFn(),
    staleTime: 60_000,
  });
  const slug = (orgData?.organization as any)?.portal_slug as string | undefined;

  // Canonical pretty URL; falls back to the legacy form only if the org has no
  // slug yet (the legacy path redirects to the pretty URL anyway).
  // linkUrl(), not the page origin: this is handed to a customer, and in the
  // native binary the page origin is `capacitor://localhost`.
  const path = slug ? `/portal/${slug}/${token}` : `/portal/${token}`;
  const url = linkUrl(path);

  const regenMut = useMutation({
    mutationFn: () => regenFn({ data: { clientId } }),
    onSuccess: (r) => {
      setToken(r.portalToken);
      setCode(null);
      qc.invalidateQueries({ queryKey: ["client", clientId] });
      toast.success(
        "Portal link regenerated. The old link and any signed-in devices are now locked out.",
      );
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  const codeMut = useMutation({
    mutationFn: () => readCodeFn({ data: { clientId } }),
    onSuccess: (r) => setCode(r.code),
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  return (
    <div className="mt-3 space-y-2 rounded-md border bg-muted/30 p-2 text-xs">
      {dialog}
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Client portal link:</span>
        <code className="max-w-full truncate rounded bg-background px-2 py-1">{url}</code>
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            navigator.clipboard.writeText(url).then(
              () => toast.success("Portal link copied"),
              () => toast.error("Copy failed"),
            )
          }
        >
          Copy
        </Button>
        <a className="text-primary underline" href={path} target="_blank" rel="noreferrer">
          Open
        </a>
        <Button
          size="sm"
          variant="ghost"
          disabled={regenMut.isPending}
          onClick={async () => {
            if (
              await confirm({
                title: "Regenerate this client's portal link?",
                description:
                  "The current link stops working and any device already signed in is logged out. Use this if the link may have leaked.",
                destructive: true,
                confirmLabel: "Regenerate link",
              })
            ) {
              regenMut.mutate();
            }
          }}
        >
          {regenMut.isPending ? "Regenerating…" : "Regenerate link"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={codeMut.isPending}
          onClick={async () => {
            // G2: revealing a working sign-in code needs an explicit
            // confirmation, and every reveal is logged to Activity server-side.
            if (
              await confirm({
                title: "Read a sign-in code to this client?",
                description:
                  "Only do this when the client is on the phone and has asked us to read them a code. It signs them into their portal, and the reveal is recorded in their Activity with your name.",
                confirmLabel: "Read code aloud",
              })
            )
              codeMut.mutate();
          }}
        >
          {codeMut.isPending ? "…" : "Read verification code"}
        </Button>
      </div>
      <p className="text-muted-foreground">
        The link opens the portal but the client must verify with a one-time code sent to their
        phone or email before seeing any account details.
      </p>
      {codeMut.isPending && (
        <p className="rounded bg-background p-2 text-sm text-muted-foreground">
          Generating a code…
        </p>
      )}
      {codeMut.isError && !codeMut.isPending && (
        <p className="rounded bg-destructive/10 p-2 text-sm text-destructive">
          Couldn't generate a code: {readableError(codeMut.error, i18n.t("common.notSaved"))} Try
          again.
        </p>
      )}
      {code && !codeMut.isPending && (
        <p className="rounded bg-background p-2 font-mono text-sm">
          Read this code to the client (valid 10 min):{" "}
          <strong className="tracking-widest">{code}</strong>
        </p>
      )}
    </div>
  );
}
