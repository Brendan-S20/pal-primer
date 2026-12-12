// The last step of Get started, as a sequence that can be resumed.
//
// ── WHAT WAS WRONG (Detroit Doo Disposal onboarding, 2026-11-09) ───────────
//
// "Create my workspace" did four things in a row: create the account, sign
// in, build the business, record the texting consent. Two faults:
//
//   1. A failure after the account existed left the page offering the same
//      button, which then called registerAccount again and was told "That
//      email already has an account". A person with an account, no business,
//      and no way forward from the screen in front of them.
//   2. The texting consent was recorded best-effort: a failure went to
//      console.error and the page moved on to /onboarding, so the record the
//      business is required to keep, and was told it was keeping, was lost.
//
// A new account has no password and no session until its owner opens the
// emailed link, so the first press stops at "check-email" and the first sign-in finishes setup
// (lib/ensure-workspace.ts). The rest of this runs for a page resumed while
// already signed in.
//
// So each step is marked done on `progress` as it lands, a retry starts from
// the first one that has not, and a failed consent stops here like any other
// failed save. The verification email stays best-effort: it is not a setting.

import { COULDNT_REACH, NO_ANSWER } from "@/lib/readable-error";
import { WRITE_NOT_SAVED } from "@/lib/error-tag";
import { NOT_SAVED_MESSAGE } from "@/lib/portal-error";

export type SignupForm = {
  email: string;
  orgName: string;
  displayName: string;
  phone: string;
  smsConsent: boolean;
  promoCode: string;
};

/**
 * Said when a promo code typed on Get started could not be stored (#1114).
 * The web names the next step; the iOS and Android apps sell nothing of
 * HoundStack's (app-store-billing), so their copy keeps the facts and drops
 * the purchase verb, as #1113 did for the trial and lock banners.
 */
export function promoLostMessage(code: string, purchaseAllowed: boolean): string {
  const facts = `We could not attach promo code ${code} to your account. Your account is set up.`;
  return purchaseAllowed
    ? `${facts} Contact us before you subscribe so we can apply it.`
    : `${facts} Contact us so we can apply it.`;
}

/** The line under the promo box once a code checks out (#1119). The server's
 *  coupon description names the subscription and checkout, which the iOS and
 *  Android apps never show (app-store-billing), so a store build says only
 *  that the code is good. Referral lines ("Referred by …") name no purchase
 *  and are shown as they come. */
export function promoAcceptedMessage(
  kind: "coupon" | "referral",
  serverMessage: string,
  purchaseAllowed: boolean,
): string {
  if (kind === "coupon" && !purchaseAllowed)
    return "Code accepted. It will be kept on your new account.";
  return serverMessage;
}

/** The line under "Create my workspace", naming what comes next (#1137). A
 *  new account stops at "Check your email": the plan step only comes after the
 *  set-password link. Only a page already signed in to the account it made
 *  (#882) goes straight on to the plan, and a store build names no purchase. */
export function signupNextStepLine(a: {
  registered: boolean;
  purchaseAllowed: boolean;
}): string | null {
  if (!a.registered) return "Next: we'll email you a link to set your password.";
  return a.purchaseAllowed ? "Next: pick a plan (or start on the free trial)." : null;
}

export type SignupProgress = { registered: boolean; bootstrapped: boolean; consentSaved: boolean };

export const newSignupProgress = (): SignupProgress => ({
  registered: false,
  bootstrapped: false,
  consentSaved: false,
});

export type SignupDeps = {
  registerAccount: (a: { data: Record<string, unknown> }) => Promise<unknown>;
  acceptPendingInvite: () => Promise<unknown>;
  bootstrapOrganization: (a: {
    data: Record<string, unknown>;
  }) => Promise<{ promoStored?: boolean | null } | null | undefined>;
  recordSmsConsent: (a: { data: { phone: string; consentText: string } }) => Promise<unknown>;
  sendEmailVerification: () => Promise<unknown>;
  readAttribution: () => { ref?: string; utm?: Record<string, string>; service?: string };
  clearAttribution: () => void;
  timezone: () => string | undefined;
  consentText: string;
  onPromoLost: (code: string) => void;
  /** Told how the verification email went, once it has gone (#786). The send
   *  is not awaited, so `finishSignup` returns before this is called: a caller
   *  that wants to say "we sent a link" or "we could not" says it from here,
   *  not from a flag read after `await finishSignup(...)`, which would always
   *  still be unset. Never called for "joined-team", where nothing is sent. */
  onVerificationSettled?: (sent: boolean) => void;
};

/** "check-email": the account was asked for and nothing else can happen until
 *  the address is confirmed. The other two are for a page that is already
 *  signed in to the account it was creating (#882). */
export type SignupOutcome = "check-email" | "joined-team" | "workspace";

export async function finishSignup(
  form: SignupForm,
  progress: SignupProgress,
  deps: SignupDeps,
): Promise<SignupOutcome> {
  const email = form.email.trim();
  const phone = form.phone.trim();

  if (!progress.registered) {
    // The account cannot be signed in to until its address is confirmed, so
    // this stops here. The business, the texting consent and the invitation
    // are taken care of at the first sign-in (lib/ensure-workspace.ts), from
    // what registerAccount kept.
    await deps.registerAccount({
      data: {
        email,
        orgName: form.orgName.trim(),
        displayName: form.displayName.trim(),
        phone: phone || undefined,
        smsConsent: form.smsConsent && !!phone,
      },
    });
    return "check-email";
  }

  if (!progress.bootstrapped) {
    // Invited without the link (opened the app and signed up directly): the
    // email path still finds the invitation, and joining it is the right
    // answer rather than a second business under the same address (#568).
    if (await deps.acceptPendingInvite()) {
      deps.clearAttribution();
      return "joined-team";
    }
    const attribution = deps.readAttribution();
    const boot = await deps.bootstrapOrganization({
      data: {
        orgName: form.orgName,
        displayName: form.displayName,
        refCode: attribution.ref,
        utm: attribution.utm,
        serviceLine: attribution.service,
        promoCode: form.promoCode.trim() || undefined,
        // The phone's or browser's zone. Without it the org kept the column
        // default, Central, on every signup (#654).
        timezone: deps.timezone(),
        // Saved as the business's contact phone and the owner's own, so
        // Settings, Profile and setup step 1 show what was typed here.
        phone: phone || undefined,
      },
    });
    progress.bootstrapped = true;
    deps.clearAttribution();
    // The code was checked on blur and the form TOLD them it was good. If
    // keeping it then failed, this is the last moment anybody can say so.
    // `promoStored` is null when there was no coupon to keep.
    if (boot?.promoStored === false) deps.onPromoLost(form.promoCode.trim());
  }

  if (form.smsConsent && phone && !progress.consentSaved) {
    await deps.recordSmsConsent({ data: { phone, consentText: deps.consentText } });
    progress.consentSaved = true;
  }

  // Verify now or later; never a reason to stop -- and never a reason to
  // WAIT, either (#786). This used to be awaited, so "Create my workspace"
  // held the owner on the button for as long as the mail provider took to
  // answer, after the business already existed: part of the 4.3 s measured
  // on live. The send is started here and left to finish on its own; a
  // failure is still logged, and nothing about it can stop the signup.
  // The result is handed to onVerificationSettled when it arrives.
  void Promise.resolve()
    .then(() => deps.sendEmailVerification())
    .then(
      () => deps.onVerificationSettled?.(true),
      (e) => {
        console.error("verification email send failed", e);
        deps.onVerificationSettled?.(false);
      },
    )
    .catch((e) => console.error("reporting the verification email failed", e));
  return "workspace";
}

/** The sentence a Get started step shows for a failure: a real message from
 *  the server is kept as it is; the browser's "Failed to fetch" is replaced
 *  by one that says what to do. */
export function signupFailureText(err: unknown): string {
  const message = err instanceof Error ? err.message.trim() : "";
  if (!message) return "Something went wrong. Try again.";
  if (NO_ANSWER.test(message)) return COULDNT_REACH;
  // The database refused the setup; its own text is in the server log (#1304).
  if (message.includes(WRITE_NOT_SAVED)) return NOT_SAVED_MESSAGE;
  // A rejected entry comes back as the validator's raw JSON (#1303); that
  // never reaches the screen.
  if (/^[[{]/.test(message)) return "Something went wrong. Try again.";
  return message;
}

/** A sign-in path that could not finish the setup leaves the sentence here for
 *  /no-workspace, which it sends the person to (#1304). */
let setupFailure: string | null = null;
export function keepSetupFailure(text: string): void {
  setupFailure = text;
}
export function keptSetupFailure(): string | null {
  return setupFailure;
}
export function forgetSetupFailure(): void {
  setupFailure = null;
}

/** What the screen says when a step failed, given how far it got. */
export function signupErrorMessage(err: unknown, progress: SignupProgress): string {
  const message = signupFailureText(err);
  return progress.registered
    ? `Your account is created, but setup did not finish: ${message} Press Try again to finish it.`
    : message;
}
