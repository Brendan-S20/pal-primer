import { useEffect, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  lookupInviteByToken,
  acceptPlatformInvite,
  checkInviteReadiness,
  inviteNeedsNewAccount,
} from "@/lib/platform-onboarding.functions";
import { inviteProblem, inviteTitle, inviteTokenCanExist, otherOrgReason } from "@/lib/invite-copy";
import { supabase } from "@/integrations/supabase/client";
import { acceptPendingInvite, rememberInviteToken } from "@/lib/ensure-workspace";
import { useOfflineSignOut } from "@/hooks/useOfflineSignOut";
import { humanizeRole } from "@/lib/humanize";
import { Logo } from "@/components/Logo";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { CheckCircle2, AlertCircle } from "lucide-react";
import { toast } from "sonner";
import { pageTitle } from "@/lib/page-title";
import { toastServerError } from "@/lib/server-outcome";

export const Route = createFileRoute("/invite/$token")({
  head: () => ({ meta: [
    { title: pageTitle("Accept invite") },
    { name: "robots", content: "noindex" },
  ] }),
  component: InvitePage,
});

// lookupInviteByToken rejects a token shorter than this before it reads anything.
const MIN_TOKEN_LENGTH = 10;

function InvitePage() {
  const { token } = Route.useParams();
  const navigate = useNavigate();
  const lookupFn = useServerFn(lookupInviteByToken);
  const acceptFn = useServerFn(acceptPlatformInvite);
  const readinessFn = useServerFn(checkInviteReadiness);
  const needsAccountFn = useServerFn(inviteNeedsNewAccount);
  const [continuing, setContinuing] = useState(false);
  const [session, setSession] = useState<{ email: string | null } | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const { signOut, dialog: signOutDialog } = useOfflineSignOut();

  const q = useQuery({
    queryKey: ["invite", token],
    queryFn: () => lookupFn({ data: { token } }),
    // A token the server refuses unread is "Invite not found" now, not after
    // three retries (#1195).
    enabled: inviteTokenCanExist(token),
  });

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      setSession(data.user ? { email: data.user.email ?? null } : null);
      setCheckingSession(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => {
      setSession(s?.user ? { email: s.user.email ?? null } : null);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  const queryClient = useQueryClient();
  // A teammate invitation (org_invites) is not a platform invite: it is
  // accepted by accept_org_invite_for_current_user, and signing in goes
  // through /auth?invite=, which keeps the token through Get started and an
  // OAuth round-trip (#568).
  const isStaff = q.data?.ok === true && q.data.kind === "staff";
  // Not while signed in as somebody else: that account can never accept it,
  // and a kept token is what sent the next launch to the invite sign-in (#1009).
  const signedInAsOther =
    !!session?.email && !!q.data?.email && session.email.toLowerCase() !== q.data.email.toLowerCase();
  useEffect(() => {
    if (isStaff && !checkingSession && !signedInAsOther) rememberInviteToken(token);
  }, [isStaff, token, checkingSession, signedInAsOther]);
  // Signed in as the invited address: can this account actually join? Asked
  // before "ready to accept", so an account that already belongs to another
  // business reads why instead of pressing a button that fails (gaps-r2-03).
  const emailMatches =
    !!session?.email &&
    !!q.data?.email &&
    session.email.toLowerCase() === q.data.email.toLowerCase();
  const readyQ = useQuery({
    queryKey: ["invite-readiness", token, session?.email ?? null],
    queryFn: () => readinessFn({ data: { token } }),
    enabled: isStaff && emailMatches,
    retry: false,
  });
  const blocked = readyQ.data && readyQ.data.ready === false ? readyQ.data : null;
  const signInTo = () =>
    isStaff
      ? navigate({ to: "/auth", search: { invite: token } as any })
      : navigate({ to: "/auth", search: { redirect: `/invite/${token}` } as any });

  // #1109 item 1: a teammate invitation whose address has no account goes
  // straight to the join form, which already holds the invited address. An
  // address that has one, or an answer that cannot be had, takes today's path
  // to sign in. Behind "Create account" since #1230 item 5, so pressing it with
  // an address that already has an account still lands on sign-in.
  const continueFromInvite = async () => {
    if (!isStaff) return signInTo();
    setContinuing(true);
    try {
      const r = await needsAccountFn({ data: { token } });
      if (r.newAccount) {
        await navigate({ to: "/get-started", search: { invite: token } as never });
        return;
      }
    } catch {
      // Falls through to sign-in.
    }
    setContinuing(false);
    signInTo();
  };

  const acceptM = useMutation({
    mutationFn: async () => {
      if (!isStaff) return acceptFn({ data: { token } });
      const joined = await acceptPendingInvite(token);
      if (!joined) throw new Error("This invitation could not be used. Ask for a new one.");
      return joined;
    },
    onSuccess: () => {
      toast.success("Welcome aboard!");
      if (isStaff) {
        // The route guard caches "no organization" for a minute; this account
        // has one now. /auth lands them where their role works.
        queryClient.removeQueries({ queryKey: ["my-org"] });
        queryClient.removeQueries({ queryKey: ["platform-context"] });
        navigate({ to: "/auth" });
        return;
      }
      navigate({ to: "/dashboard" });
    },
    // accept_org_invite_for_current_user refuses with a RAISE (P0001) that
    // says why; that sentence is what the person reads (#662).
    onError: (e) =>
      toastServerError(e, { fallback: "This invitation could not be used. Ask for a new one." }),
  });

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 px-4 py-8">
      <Link to="/" aria-label="HoundStack" className="flex justify-center">
        <Logo variant="landscape" className="h-9 text-primary" />
      </Link>
      <Card className="w-full">
        <CardHeader>
          {/* The page's one h1 (CardTitle is a div), so the heading list and
              "next heading" land on what the page is. */}
          <h1 className="font-semibold leading-none tracking-tight">{inviteTitle(q.data?.kind)}</h1>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* A token that can't exist is "Invite not found" at once: it never
              waits on the session check, which took about 3 s on live (#1287). */}
          {q.isLoading || (checkingSession && inviteTokenCanExist(token)) ? (
            <div className="text-sm text-muted-foreground">Checking invite…</div>
          ) : q.isError && !q.data && token.length >= MIN_TOKEN_LENGTH ? (
            // The lookup request itself failed (offline, server down). That
            // says nothing about the invite, so it must not read "not found".
            <div role="alert" className="flex items-start gap-2 text-sm">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
              <div>
                <div className="font-medium">Couldn't check this invite</div>
                <div className="text-muted-foreground">
                  We couldn't reach HoundStack. Check your connection and reload this page to try
                  again.
                </div>
              </div>
            </div>
          ) : !q.data?.ok ? (
            <div className="flex items-start gap-2 text-sm">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
              <div>
                <div className="font-medium">Can't use this invite</div>
                <div className="text-muted-foreground">{inviteProblem(q.data ?? {})}</div>
              </div>
            </div>
          ) : (
            <>
              <div className="space-y-1 text-sm">
                <div className="text-muted-foreground">You've been invited to join</div>
                <div className="break-words text-lg font-semibold">
                  {q.data.organization_name ?? "a new organization"}
                </div>
                {/* "as", "· for" and the address are four flex items on one
                    line, and the monospace address alone is most of a phone's
                    width. Wrapping is the only way this fits; the address still
                    needs somewhere to break when it is the whole line. */}
                <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                  as <Badge variant="outline">{q.data.role_label ?? humanizeRole(q.data.role)}</Badge> · for <span className="break-all font-mono">{q.data.email}</span>
                </div>
              </div>

              {!session ? (
                <div className="space-y-2">
                  <div className="text-sm text-muted-foreground">
                    {isStaff ? (
                      <>Sign in or create an account as <strong className="break-all">{q.data.email}</strong> to accept.</>
                    ) : (
                      <>Sign in as <strong className="break-all">{q.data.email}</strong> to accept.</>
                    )}
                  </div>
                  {isStaff ? (
                    // Two ways in, each named (#1230 item 5). One "Continue"
                    // went to the join form for a new address, and someone
                    // who already had an account had to find the small
                    // "Sign in" link on the next screen. Both carry the token.
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Button
                        variant="outline"
                        className="w-full"
                        disabled={continuing}
                        onClick={() => signInTo()}
                        data-invite-action="sign-in"
                      >
                        Sign in
                      </Button>
                      <Button
                        className="w-full"
                        disabled={continuing}
                        onClick={continueFromInvite}
                        data-invite-action="create-account"
                      >
                        Create account
                      </Button>
                    </div>
                  ) : (
                    <Button className="w-full" onClick={() => signInTo()}>
                      Sign in
                    </Button>
                  )}
                </div>
              ) : session.email?.toLowerCase() !== q.data.email?.toLowerCase() ? (
                <div className="space-y-2">
                  <div className="rounded-md bg-destructive/10 p-2 text-sm text-destructive">
                    You're signed in as <strong className="break-all">{session.email}</strong>, but this invite is for{" "}
                    <strong className="break-all">{q.data.email}</strong>. Sign out and sign back in with the right email.
                  </div>
                  <Button variant="outline" className="w-full" onClick={async () => {
                    // Switching accounts on a shared device: the outgoing
                    // account's cached day, queued jobs and photos of customer
                    // property must not survive the switch — and unsynced work
                    // is pushed before any of it is dropped. If they decide to
                    // keep it, stay put rather than half-switching.
                    if (!(await signOut())) return;
                    signInTo();
                  }}>
                    Sign out &amp; switch accounts
                  </Button>
                </div>
              ) : isStaff && readyQ.isLoading ? (
                <div className="text-sm text-muted-foreground">Checking your account…</div>
              ) : blocked ? (
                <div className="space-y-2">
                  <div className="rounded-md bg-destructive/10 p-2 text-sm text-destructive">
                    {otherOrgReason(
                      session.email,
                      blocked.current_organization_name,
                      q.data.organization_name,
                      blocked.current_role,
                    )}
                  </div>
                  <Button
                    variant="outline"
                    className="w-full"
                    onClick={async () => {
                      if (!(await signOut())) return;
                      signInTo();
                    }}
                  >
                    Sign out &amp; use another account
                  </Button>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-start gap-2 text-sm text-emerald-700">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                    <div>Signed in as <strong className="break-all">{session.email}</strong>, ready to accept.</div>
                  </div>
                  <Button className="w-full" disabled={acceptM.isPending} onClick={() => acceptM.mutate()}>
                    {acceptM.isPending ? "Accepting…" : "Accept invite"}
                  </Button>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
      <p className="text-center text-xs text-muted-foreground">
        <a className="underline" href="/legal/terms">Terms</a>
        {" · "}
        <a className="underline" href="/legal/privacy">Privacy</a>
      </p>
      {signOutDialog}
    </main>
  );
}
