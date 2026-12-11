import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { saasPurchaseAllowed } from "@/lib/app-store-billing";
import { platform } from "@/lib/native";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  clearSignupAttribution,
  readSignupAttribution,
  stashSignupAttribution,
  stashSignupPromoCode,
} from "@/lib/signup-attribution";
import { supabase } from "@/integrations/supabase/client";
import { bootstrapOrganization, recordSmsConsent, validateSignupCode } from "@/lib/org.functions";
import { registerAccount, sendEmailVerification } from "@/lib/auth-entry.functions";
import { lookupInviteByToken } from "@/lib/platform-onboarding.functions";
import { inviteTokenCanExist } from "@/lib/invite-copy";
import {
  acceptPendingInvite,
  pendingInviteToken,
  rememberInviteToken,
} from "@/lib/ensure-workspace";
import { humanizeRole } from "@/lib/humanize";
import { toast } from "sonner";
import { sendWithVerifyNotice } from "@/lib/verify-email-copy";
import { showSignupVerifyNotice } from "@/lib/verify-email-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PublicShell } from "@/components/PublicShell";
import { SMS_CONSENT_TEXT, SmsOptInFields, SmsOptInHeading } from "@/components/SmsOptInFields";
import { APP_NAME } from "@/lib/scoop";
import { isValidOrgName } from "@/lib/dna-linkage";
import { pageTitle } from "@/lib/page-title";
import { deviceTimezone } from "@/lib/org-timezone";
import { handOffSignupEmail, takeSignupEmail } from "@/lib/signup-email";
import { CheckYourEmail } from "@/components/CheckYourEmail";
import {
  finishSignup,
  newSignupProgress,
  promoAcceptedMessage,
  promoLostMessage,
  signupErrorMessage,
  signupFailureText,
  signupNextStepLine,
} from "@/lib/finish-signup";
import {
  clearSignupDraft,
  readSignupDraft,
  saveSignupDraft,
  SIGNUP_INTERRUPTED_MESSAGE,
} from "@/lib/signup-draft";
import {
  readSessionEmail,
  resumeSignup,
  SIGNUP_RESUMED_SIGNED_IN_MESSAGE,
} from "@/lib/signup-resume";

// The Get-started walkthrough (Brendan's re-review): account creation is a
// guided path, not a tab on the sign-in card. Steps: account → business →
// texting consent (Twilio/TCPA compliance) → then straight into /onboarding
// for the plan picker + embedded payment, one continuous flow.
export const Route = createFileRoute("/get-started")({
  // ?email= is still read so an old link works, but it is moved into
  // sessionStorage and taken off the URL on arrival (#651). /auth and
  // /sign-up hand the address over in sessionStorage to begin with.
  // ref/utm_* also land here directly when a marketing link skips /sign-up.
  validateSearch: (s: Record<string, unknown>) => ({
    email: typeof s.email === "string" ? s.email : undefined,
    // An invitation token, carried from /auth?invite=… (#568). With one, this
    // page creates the account and joins the inviting business; it never asks
    // for a business name.
    invite: typeof s.invite === "string" ? s.invite : undefined,
    ref: typeof s.ref === "string" ? s.ref : undefined,
    utm_source: typeof s.utm_source === "string" ? s.utm_source : undefined,
    utm_medium: typeof s.utm_medium === "string" ? s.utm_medium : undefined,
    utm_campaign: typeof s.utm_campaign === "string" ? s.utm_campaign : undefined,
    utm_term: typeof s.utm_term === "string" ? s.utm_term : undefined,
    utm_content: typeof s.utm_content === "string" ? s.utm_content : undefined,
    // The service line the visitor came for (site-r2-03). Validated by
    // requestedServiceLine when it is stashed; an unknown value is ignored.
    service: typeof s.service === "string" ? s.service : undefined,
  }),
  head: () => ({
    meta: [
      { title: pageTitle("Get started") },
      { name: "description", content: `Create your ${APP_NAME} workspace.` },
    ],
  }),
  component: GetStartedPage,
});

// The consent sentence and the opt-in fields live in one shared component so
// the public evidence page at /legal/sms-opt-in renders exactly what this step
// renders (#451). Re-exported here for ensure-workspace.ts.
export { SMS_CONSENT_TEXT } from "@/components/SmsOptInFields";

// Not "Texting". The last step creates the workspace; the texting opt-in is one
// optional control inside it. Naming the step after the opt-in made messaging
// look like a required stage of signing up — Twilio read the flow that way and
// rejected the toll-free verification for it (30475).
const STEPS = ["Your account", "Your business", "Finish"] as const;

function GetStartedPage() {
  const search = Route.useSearch();
  const navigate = useNavigate();
  // An address in the URL is in history, in referrers and in analytics. Take
  // it off before anything else (#651); the page reads it from the hand-off.
  useEffect(() => {
    if (!search.email) return;
    handOffSignupEmail(search.email);
    navigate({ to: "/get-started", search: { ...search, email: undefined }, replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.email]);
  if (search.email) return null;
  return search.invite ? <JoinTeamPage token={search.invite} /> : <NewBusinessPage />;
}

function NewBusinessPage() {
  const navigate = useNavigate();
  const search = Route.useSearch();
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The account has been asked for: nothing more happens here until the
  // link sent to the address is opened.
  const [sentTo, setSentTo] = useState<string | null>(null);

  // No password is asked for here: it is set from the emailed link, once the
  // inbox is proved (lib/auth-entry.functions.ts).
  const [email, setEmail] = useState("");
  const [orgName, setOrgName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [phone, setPhone] = useState("");
  const [smsConsent, setSmsConsent] = useState(false);
  // How far "Create my workspace" got, so a retry resumes rather than
  // repeats (src/lib/finish-signup.ts). Above the `sentTo` early
  // return, so it is called on every render.
  const progress = useRef(newSignupProgress());
  // A restored draft is checked against the session on this device before
  // the last step decides what to say (#882): a reload
  // after "Create my workspace" made the account is already signed in.
  const [resuming, setResuming] = useState(false);
  const [resumedSignedIn, setResumedSignedIn] = useState(false);
  // Nothing is written until what was kept has been read back, so the first,
  // empty render can never overwrite a draft it was about to restore.
  const draftRead = useRef(false);

  // "Promo or referral code" (optional). Validated server-side for a friendly
  // hint, but an invalid code NEVER blocks signup — the server drops bad codes
  // at org creation anyway.
  const [promoCode, setPromoCode] = useState("");
  const [promoStatus, setPromoStatus] = useState<
    | { valid: false; message: string }
    | { valid: true; kind: "coupon" | "referral"; message: string }
    | null
  >(null);
  const [promoChecking, setPromoChecking] = useState(false);

  // A page drawn afresh partway through sign-up (a reload, a remount, a second
  // tab) used to start again from an empty first step with no word of why
  // (#785 (a)). What was typed comes back, at the step it was on, and a create
  // that was still working when the page went says so.
  useEffect(() => {
    const handed = takeSignupEmail();
    const draft = readSignupDraft();
    const sameSignup =
      draft && (!handed || handed.toLowerCase() === draft.email.trim().toLowerCase());
    if (draft && sameSignup) {
      setEmail((typed) => typed || draft.email);
      setOrgName(draft.orgName);
      setDisplayName(draft.displayName);
      setPhone(draft.phone);
      setSmsConsent(draft.smsConsent);
      if (draft.promoCode) setPromoCode(draft.promoCode);
      const step1Ok = isValidOrgName(draft.orgName) && draft.displayName.trim().length > 0;
      const step = draft.step === 2 && !step1Ok ? 1 : draft.step;
      setStep(step);
      if (step > 0) {
        setResuming(true);
        void readSessionEmail(() => supabase.auth.getSession()).then((sessionEmail) => {
          const resume = resumeSignup({ email: draft.email, step }, sessionEmail);
          if (resume.signedIn) {
            // The account exists and this device is signed in to it: the
            // create carries on from building the business (finishSignup
            // skips registerAccount and the sign-in). The business build is
            // safe to run again (bootstrap_organization is idempotent).
            progress.current.registered = true;
            setResumedSignedIn(true);
          }
          if (draft.creating) {
            setError(
              resume.signedIn ? SIGNUP_RESUMED_SIGNED_IN_MESSAGE : SIGNUP_INTERRUPTED_MESSAGE,
            );
          }
          setResuming(false);
        });
      }
    } else {
      if (draft) clearSignupDraft();
      if (handed) setEmail((typed) => typed || handed);
    }
    draftRead.current = true;
  }, []);

  useEffect(() => {
    if (!draftRead.current || sentTo) return;
    saveSignupDraft({
      step,
      email,
      orgName,
      displayName,
      phone,
      smsConsent,
      promoCode,
      creating: busy && step === 2,
    });
  }, [step, email, orgName, displayName, phone, smsConsent, promoCode, busy, sentTo]);

  const checkPromo = async (value: string) => {
    const code = value.trim();
    stashSignupPromoCode(code); // survives the OAuth bounce (auth.tsx bootstrap)
    if (!code) {
      setPromoStatus(null);
      return;
    }
    setPromoChecking(true);
    try {
      const r = await validateSignupCode({ data: { code } });
      setPromoStatus(r);
    } catch {
      setPromoStatus(null); // validation hiccups must not scare anyone off signup
    } finally {
      setPromoChecking(false);
    }
  };

  // Persist any ref/utm params so they survive the multi-step flow (and the
  // OAuth round-trip) until org creation; a referral link's code pre-fills the
  // promo box so the new owner can SEE their referral is attached.
  useEffect(() => {
    stashSignupAttribution(search as Record<string, unknown>);
    const stashed = readSignupAttribution();
    const prefill = stashed.promo ?? stashed.ref;
    if (prefill) {
      setPromoCode(prefill);
      checkPromo(prefill);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const step0Valid = /.+@.+\..+/.test(email);

  const step1Valid = isValidOrgName(orgName) && displayName.trim().length > 0;
  // Not while a restored draft is still being checked against the session:
  // that decides whether the account is asked for or already there (#882).
  const canFinish = !resuming;

  // What the first "Create my workspace" sent, for Check your email's resend
  // (#1137). The same server path as the first send, so the same throttles.
  const sentDetails = useRef<{ data: Record<string, unknown> } | null>(null);
  const resendSignupLink = () =>
    sentDetails.current
      ? registerAccount(sentDetails.current as never)
      : Promise.reject(new Error("Start again from Get started to send a new link."));

  const finish = async () => {
    setError(null);
    setBusy(true);
    try {
      const outcome = await finishSignup(
        { email, orgName, displayName, phone, smsConsent, promoCode },
        progress.current,
        {
          registerAccount: (a) => {
            // Kept as sent, so "Send the link again" asks with the same
            // details: different ones would drop what the account holds.
            sentDetails.current = a;
            return registerAccount(a as never);
          },
          acceptPendingInvite: () => acceptPendingInvite(),
          bootstrapOrganization: (a) => bootstrapOrganization(a as never),
          recordSmsConsent: (a) => recordSmsConsent(a),
          // The notice about the verify link (#776) is drawn when the send
          // itself settles, which can be after finishSignup returns (#824).
          sendEmailVerification: sendWithVerifyNotice(
            () => sendEmailVerification(),
            email,
            showSignupVerifyNotice,
          ),
          readAttribution: readSignupAttribution,
          clearAttribution: clearSignupAttribution,
          timezone: deviceTimezone,
          consentText: SMS_CONSENT_TEXT,
          // Signup is not blocked and the account is already created --
          // losing a discount is not worth losing a customer over -- but it is
          // said here and held on screen.
          onPromoLost: (code) =>
            toast.warning(promoLostMessage(code, saasPurchaseAllowed(platform())), {
              duration: 15000,
            }),
        },
      );
      // The kept draft (#785) is spent on every way out.
      if (outcome === "check-email") {
        // The promo code and referral stay on this device for the first
        // sign-in, which builds the workspace (lib/ensure-workspace.ts).
        stashSignupPromoCode(promoCode.trim());
        clearSignupDraft();
        setBusy(false);
        setSentTo(email);
        return;
      }
      if (outcome === "joined-team") {
        clearSignupDraft();
        navigate({ to: "/auth" });
        return;
      }
      clearSignupDraft();
      navigate({ to: "/onboarding" });
    } catch (err) {
      setBusy(false);
      setError(signupErrorMessage(err, progress.current));
    }
  };

  const nextStepLine = signupNextStepLine({
    registered: progress.current.registered,
    purchaseAllowed: saasPurchaseAllowed(platform()),
  });

  const webSignup = saasPurchaseAllowed(platform());
  // On the first step "No credit card" sits under the heading, not above it.
  const tagline = !webSignup
    ? "Set up your workspace in about two minutes."
    : step === 0 && !sentTo
      ? undefined
      : "No credit card";

  if (sentTo) {
    return (
      <PublicShell tagline={tagline} className="max-w-lg">
        <div className="rounded-xl border bg-card p-(--card-pad) shadow-sm">
          <CheckYourEmail
            email={sentTo}
            inviteToken={pendingInviteToken() ?? undefined}
            onResend={resendSignupLink}
          />
        </div>
      </PublicShell>
    );
  }

  return (
    <PublicShell tagline={tagline} className="max-w-lg">
      {/* Not on step 0, which asks only for the sign-in details (#651). */}
      {step > 0 && (
        <div className="flex items-center gap-2">
          {STEPS.map((label, i) => (
            <div key={label} className="flex flex-1 items-center gap-2">
              <div
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                  i <= step
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-muted-foreground"
                }`}
              >
                {i < step ? "✓" : i + 1}
              </div>
              <span
                className={`text-xs sm:text-sm ${i === step ? "font-medium" : "text-muted-foreground"}`}
              >
                {label}
              </span>
              {i < STEPS.length - 1 && <div className="h-px flex-1 bg-border" />}
            </div>
          ))}
        </div>
      )}

      <div className="rounded-xl border bg-card p-(--card-pad) shadow-sm">
        {step === 0 && (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!step0Valid) return;
              setError(null);
              setStep(1);
            }}
          >
            <div>
              <h1 className="text-lg font-semibold">
                {webSignup ? "Start your 14-day free trial" : "Create your account"}
              </h1>
              {webSignup && <p className="text-sm font-medium">No credit card</p>}
              <p className="text-sm text-muted-foreground">
                You'll use this to sign in. We'll email you a link to set your password.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="gs-email">Email</Label>
              <Input
                id="gs-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                maxLength={255}
              />
            </div>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <Button type="submit" className="w-full" disabled={!step0Valid}>
              Continue
            </Button>
            <p className="text-center text-xs text-muted-foreground">
              Already have an account?{" "}
              <Link to="/auth" className="underline">
                Sign in
              </Link>
            </p>
          </form>
        )}

        {step === 1 && (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (step1Valid) setStep(2);
            }}
          >
            <div>
              <h1 className="text-lg font-semibold">About your business</h1>
              <p className="text-sm text-muted-foreground">
                This names your workspace. You can change it later.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="gs-org">Business name</Label>
              <Input
                id="gs-org"
                required
                value={orgName}
                onChange={(e) => setOrgName(e.target.value)}
                placeholder="Riverside Pet Care"
                maxLength={120}
              />
              {orgName.trim().length > 0 && !isValidOrgName(orgName) && (
                <p className="text-xs text-destructive">
                  Enter your real business name (not blank or a placeholder like "Test").
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="gs-name">Your name</Label>
              <Input
                id="gs-name"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Jane Doe"
                maxLength={120}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="gs-promo">
                Promo or referral code{" "}
                <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Input
                id="gs-promo"
                value={promoCode}
                onChange={(e) => {
                  setPromoCode(e.target.value);
                  setPromoStatus(null);
                }}
                onBlur={() => checkPromo(promoCode)}
                placeholder="e.g. LAUNCH20"
                maxLength={40}
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
              />
              {promoChecking ? (
                <p className="text-xs text-muted-foreground">Checking code…</p>
              ) : promoStatus && promoCode.trim() ? (
                promoStatus.valid ? (
                  <p className="text-xs text-emerald-600">
                    ✓{" "}
                    {promoAcceptedMessage(
                      promoStatus.kind,
                      promoStatus.message,
                      saasPurchaseAllowed(platform()),
                    )}
                  </p>
                ) : (
                  <p className="text-xs text-amber-600">{promoStatus.message}</p>
                )
              ) : null}
            </div>
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={() => setStep(0)}>
                Back
              </Button>
              <Button type="submit" className="flex-1" disabled={!step1Valid}>
                Continue
              </Button>
            </div>
          </form>
        )}

        {step === 2 && (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (canFinish) finish();
            }}
          >
            {resumedSignedIn && !error && (
              <p className="break-words text-sm text-muted-foreground" data-signup-resumed>
                Your account for {email.trim()} is created and you are signed in. Press Finish
                setting up to build your workspace.
              </p>
            )}
            <SmsOptInHeading />
            <SmsOptInFields
              phone={phone}
              onPhoneChange={setPhone}
              smsConsent={smsConsent}
              onSmsConsentChange={setSmsConsent}
            />
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <div className="flex gap-2">
              {/* Once the account exists, going back to change the email or
                  password would only lead to "already has an account". */}
              <Button
                type="button"
                variant="outline"
                onClick={() => setStep(1)}
                disabled={busy || progress.current.registered}
              >
                Back
              </Button>
              <Button type="submit" className="flex-1" disabled={busy || !canFinish}>
                {busy
                  ? "Creating your workspace…"
                  : progress.current.registered
                    ? error
                      ? "Try again"
                      : "Finish setting up"
                    : "Create my workspace"}
              </Button>
            </div>
            {/* What actually comes next (#1137): the emailed link for a new
                account, the plan only for a page already signed in. A store
                build names no purchase step (app-store-billing). */}
            {nextStepLine && (
              <p className="text-center text-xs text-muted-foreground" data-signup-next-step>
                {nextStepLine}
              </p>
            )}
          </form>
        )}
      </div>
    </PublicShell>
  );
}

/**
 * The invited teammate's path through Get started (#568).
 *
 * Before this, /auth sent a new address here without the token and the page
 * asked for a business name, so the person who was invited became the owner
 * of a new, empty business and the invitation stayed pending forever. Here
 * they create an account with the invited address and join the business that
 * invited them, with the role it chose. No organization is created.
 */
function JoinTeamPage({ token }: { token: string }) {
  const navigate = useNavigate();
  const q = useQuery({
    queryKey: ["invite", token],
    queryFn: () => lookupInviteByToken({ data: { token } }),
    retry: false,
  });
  const invite = q.data?.ok && q.data.kind === "staff" ? q.data : null;

  // Prefilled from the invitation itself, not from the URL (#651).
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);

  useEffect(() => {
    rememberInviteToken(token);
  }, [token]);
  useEffect(() => {
    // The hand-off from /auth is the same address (the invitation's); drain
    // it so it does not linger in the tab.
    takeSignupEmail();
  }, []);
  useEffect(() => {
    if (invite?.email) setEmail((typed) => typed || invite.email!);
  }, [invite?.email]);
  // The name the inviter typed, to keep or change; theirs wins (#1030).
  useEffect(() => {
    if (invite?.invitee_name) setDisplayName((typed) => typed || invite.invitee_name!);
  }, [invite?.invitee_name]);

  const emailMatches = !!invite?.email && email.trim().toLowerCase() === invite.email.toLowerCase();
  const valid = emailMatches && displayName.trim().length > 0;

  const join = async () => {
    setError(null);
    setBusy(true);
    try {
      await registerAccount({
        data: { email: email.trim(), displayName: displayName.trim() },
      });
      // The invitation is accepted at the first sign-in, after the address
      // is confirmed. No email carries the token: this device keeps it, and
      // anywhere else the invitation link is opened again.
      setBusy(false);
      setSentTo(email);
    } catch (err) {
      setBusy(false);
      setError(signupFailureText(err));
    }
  };

  return (
    <PublicShell tagline="Join your team on HoundStack." className="max-w-lg">
      <div className="rounded-xl border bg-card p-(--card-pad) shadow-sm">
        {sentTo ? (
          <CheckYourEmail
            email={sentTo}
            inviteToken={token}
            onResend={() =>
              registerAccount({
                data: { email: sentTo.trim(), displayName: displayName.trim() },
              })
            }
          />
        ) : q.isLoading ? (
          <p className="text-sm text-muted-foreground">Checking your invitation…</p>
        ) : q.isError && !q.data && inviteTokenCanExist(token) ? (
          // The lookup itself failed (offline, server down, a failed read on
          // the server since #1433). That says nothing about the invite, so it
          // must not read "We couldn't find it." Same card as /invite/:token
          // (#1432). A token that can't exist is refused by the validator and
          // still reads "We couldn't find it."
          <div role="alert" className="space-y-3">
            <h1 className="text-lg font-semibold">Couldn't check this invite</h1>
            <p className="text-sm text-muted-foreground">
              We couldn't reach HoundStack. Check your connection and reload this page to try again.
            </p>
          </div>
        ) : !invite ? (
          <div className="space-y-3">
            <h1 className="text-lg font-semibold">This invitation can't be used</h1>
            <p className="text-sm text-muted-foreground">
              {q.data?.reason === "expired"
                ? "It has expired."
                : q.data?.reason === "revoked"
                  ? "It was cancelled."
                  : q.data?.reason === "accepted"
                    ? "It has already been used. Sign in instead."
                    : "We couldn't find it."}{" "}
              Ask whoever invited you to send a new one.
            </p>
            <Button asChild variant="outline" className="w-full">
              <Link to="/auth">Go to sign in</Link>
            </Button>
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (valid) join();
            }}
          >
            <div className="min-w-0">
              <h1 className="text-lg font-semibold">
                Join <bdi className="break-words">{invite.organization_name ?? "your team"}</bdi>
              </h1>
              <p className="text-sm text-muted-foreground">
                You were invited as {invite.role_label ?? humanizeRole(invite.role ?? "")}. Create
                your account to join. We'll email you a link to set your password.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="gs-email">Email</Label>
              <Input
                id="gs-email"
                type="email"
                required
                value={email}
                // The invitation's address, and the only one that can join it.
                readOnly={!!invite.email}
                onChange={(e) => setEmail(e.target.value)}
              />
              {email.trim().length > 0 && !emailMatches && (
                <p className="text-xs text-destructive">
                  This invitation was sent to <span className="break-words">{invite.email}</span>.
                  Use that address.
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="gs-name">Your name</Label>
              <Input
                id="gs-name"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Jane Doe"
                maxLength={80}
              />
            </div>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <Button type="submit" className="w-full" disabled={!valid || busy}>
              {busy ? "Joining…" : "Create account and join"}
            </Button>
            <p className="text-center text-xs text-muted-foreground">
              Already have an account?{" "}
              <Link to="/auth" search={{ invite: token } as never} className="underline">
                Sign in
              </Link>
            </p>
          </form>
        )}
      </div>
    </PublicShell>
  );
}
