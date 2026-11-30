import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { appOrigin } from "@/lib/app-origin";
import { requestPasswordReset } from "@/lib/password-recovery";
import { SIGNUP_LINK_SENT_AT, SIGNUP_ORG_PENDING } from "@/lib/signup-marker";
import type { AccountAtAddress } from "@/lib/signup-account.server";
import {
  isPasswordRejection,
  LEAKED_PASSWORD_REASON,
  passwordRejectionMessage,
  passwordSchema,
} from "@/lib/password-policy";

function appUrl() {
  return appOrigin();
}

// What an anonymous caller is told about an address: the same for every
// address, with nothing looked up. It used to say whether the address had an
// account or an open invitation. No page calls it any more. It stays,
// answering "go to the password step", for tabs and app builds loaded before.
export const checkEmailAccount = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ email: z.string().trim().email().max(255) }).parse(d))
  .handler(async () => ({ exists: true, pendingInvite: false }));

// The password half of Get started's first step (#807). The shared rules are
// checked in the browser as the person types; this adds the one rule only a
// server can check, the leaked-password list the auth server also consults,
// so a breached password is named when the person leaves the field or presses
// Continue, not after they have filled in the rest of the walkthrough.
//
// Anonymous on purpose: nobody is signed in yet. It reads nothing and writes
// nothing; the password is not stored or logged, and only a five-character
// hash prefix leaves this server (lib/password-breach.ts). "Couldn't tell" is
// `ok: true`: registerAccount's auth-server check stays the source of truth.
export const checkNewPassword = createServerFn({ method: "POST" })
  // The shared rules, as for registerAccount. The form sends only a password
  // they already pass, so a refusal here means a caller other than the form.
  .inputValidator((d) => z.object({ password: passwordSchema }).parse(d))
  .handler(async ({ data }): Promise<{ ok: boolean; problem: string | null }> => {
    const { isPasswordBreached } = await import("@/lib/password-breach");
    if ((await isPasswordBreached(data.password)) === true) {
      return { ok: false, problem: passwordRejectionMessage(LEAKED_PASSWORD_REASON) };
    }
    return { ok: true, problem: null };
  });

export const SIGNUP_FAILED = "We couldn't create the account just now. Try again.";
export const SIGNUP_EMAIL_LIMITED =
  "Too many sign-up emails are going out just now. Try again in a few minutes.";

/** An account whose confirmation was sent this long after it was created was
 *  already waiting before this request. */
const SAME_REQUEST_MS = 900;

export type SignupDetails = {
  email: string;
  password: string;
  orgName?: string;
  displayName: string;
  phone?: string;
  smsConsent?: boolean;
  inviteToken?: string;
};

/** After a set-password link goes to a waiting address, further signups for
 *  it change nothing and send nothing for this long. Without it, each one
 *  would end the link already in the inbox and spend the project's hourly
 *  email limit. */
export const SIGNUP_LINK_QUIET_MS = 10 * 60_000;

/** A password nobody is told. Mixed so any character-class rule accepts it. */
const unknowablePassword = () => `Aa1!${crypto.randomUUID()}${crypto.randomUUID()}`.slice(0, 72);

export type SignupChecks = {
  /** The account holding an address, null when there is none. Throws when it
   *  cannot tell. */
  findAccount: (email: string) => Promise<AccountAtAddress | null>;
  /** True only when the password is known to be on the leaked list. */
  isBreached: (password: string) => Promise<boolean | null>;
  now?: () => number;
};

/** Addresses being taken back right now, so signups arriving together share
 *  one email. This server instance only. */
const takingBack = new Map<string, Promise<void>>();

function takeBackOnce(
  auth: any,
  admin: any,
  email: string,
  account: AccountAtAddress,
  now: number,
): Promise<void> {
  const running = takingBack.get(account.id);
  if (running) return running;
  const started = takeBackWaitingAccount(auth, admin, email, account, now).finally(() =>
    takingBack.delete(account.id),
  );
  takingBack.set(account.id, started);
  return started;
}

/**
 * A second signup for an address still waiting for confirmation. It has two
 * claims on it and no way to tell which is the owner's. Keeping the first
 * password lets whoever signed up first get in once the owner confirms; taking
 * the latest lets whoever signs up last do the same. So neither is kept: the
 * password is replaced with one nobody knows, which also ends every link sent
 * so far, the details typed at signup are dropped, and a set-password link
 * goes to the inbox.
 *
 * Done once per quiet period. Within it the password is already one nobody
 * knows, and doing it again would only end the link just sent.
 */
async function takeBackWaitingAccount(
  auth: any,
  admin: any,
  email: string,
  account: AccountAtAddress,
  now: number,
): Promise<void> {
  const sentAt = Date.parse(String(account.app_metadata?.[SIGNUP_LINK_SENT_AT] ?? ""));
  if (now - sentAt < SIGNUP_LINK_QUIET_MS) return;

  const { error: updateErr } = await admin.auth.admin.updateUserById(account.id, {
    password: unknowablePassword(),
    user_metadata: { org_name: null, display_name: null, phone: null, sms_consent: null },
    // Noted before the email goes, so a signup arriving meanwhile sends none.
    app_metadata: {
      [SIGNUP_ORG_PENDING]: null,
      [SIGNUP_LINK_SENT_AT]: new Date(now).toISOString(),
    },
  });
  if (updateErr) {
    // An older password left in place is not something to report as done.
    console.error("signup account update failed", updateErr.code ?? updateErr.status);
    throw new Error(SIGNUP_FAILED);
  }

  // This link confirms the address too, once its owner sets a password. The
  // password change above cleared the auth server's record of earlier emails,
  // so its own gap between emails does not refuse this one.
  const sent = await requestPasswordReset(auth, email, `${appUrl()}/reset-password`);
  if (!sent.ok) {
    console.error("signup set-password email failed");
    // No email went: the next try must be able to send one.
    const { error } = await admin.auth.admin.updateUserById(account.id, {
      app_metadata: { [SIGNUP_LINK_SENT_AT]: null },
    });
    if (error) console.error("signup account update failed", error.code ?? error.status);
    throw new Error(SIGNUP_FAILED);
  }
}

/**
 * Ask the auth server for a new account that only the inbox can confirm.
 *
 * Returns nothing, and says nothing different for an address that has an
 * account, an invitation, or neither.
 *
 * Whether the address is already waiting for confirmation is looked up first,
 * so that case never depends on how long the auth server makes callers wait
 * between emails (see takeBackWaitingAccount).
 *
 * @param auth a client holding the public key, so the project's own "confirm
 *   email" setting, password rules and email limits apply.
 * @param admin the service-role client.
 */
export async function signUpUnconfirmed(
  auth: any,
  admin: any,
  data: SignupDetails,
  { findAccount, isBreached, now = Date.now }: SignupChecks,
): Promise<void> {
  // Asked here, for every address: the path for a waiting address never gives
  // the auth server the password, so its refusal alone would tell them apart.
  if ((await isBreached(data.password)) === true) {
    throw new Error(passwordRejectionMessage(LEAKED_PASSWORD_REASON));
  }

  const waitingAccount = async () => {
    let account: AccountAtAddress | null;
    try {
      account = await findAccount(data.email);
    } catch (e) {
      console.error("signup account lookup failed", (e as Error).message);
      throw new Error(SIGNUP_FAILED);
    }
    return account && !account.email_confirmed_at ? account : null;
  };

  const before = await waitingAccount();
  if (before) return takeBackOnce(auth, admin, data.email, before, now());

  const emailRedirectTo = data.inviteToken
    ? `${appUrl()}/auth?invite=${encodeURIComponent(data.inviteToken)}`
    : `${appUrl()}/auth`;
  const { data: result, error } = await auth.auth.signUp({
    email: data.email,
    password: data.password,
    options: {
      emailRedirectTo,
      data: {
        org_name: data.orgName || null,
        display_name: data.displayName,
        phone: data.phone || null,
        sms_consent: data.smsConsent && data.phone ? true : null,
      },
    },
  });
  if (error) {
    // Said only when "confirm email" is off or by older auth servers; never
    // passed on.
    if (/already (been )?registered/i.test(error.message)) return;
    // A password the shared rules passed but the auth server still refused
    // (its leaked-password check): shown on a password field.
    if (isPasswordRejection(error)) throw new Error(passwordRejectionMessage(error.message));
    // Whatever else was said, an account may have appeared at the address
    // since the look above: "wait before another email to this address", or
    // two signups creating it at once. Its password and link must not survive.
    const since = await waitingAccount();
    if (since) return takeBackOnce(auth, admin, data.email, since, now());
    if (/for security purposes/i.test(error.message)) return;
    if (error.status === 429) throw new Error(SIGNUP_EMAIL_LIMITED);
    console.error("signup failed", error.code ?? error.status);
    throw new Error(SIGNUP_FAILED);
  }

  const user = result?.user;
  // A confirmed account comes back as a stand-in with no identities, and
  // nothing about the real one has changed.
  if (!user?.identities?.length) return;
  if (user.email_confirmed_at) {
    // The project is confirming addresses by itself. That is a production
    // setting this code relies on being on.
    console.error("signup: the auth server confirmed an address without an email");
    return;
  }

  // Another signup got in between the look above and this one.
  const waitingSinceBefore =
    Date.parse(user.confirmation_sent_at ?? "") - Date.parse(user.created_at ?? "") >
    SAME_REQUEST_MS;
  if (waitingSinceBefore) return takeBackOnce(auth, admin, data.email, user, now());

  // app_metadata, which the person cannot write. A business was named by the
  // only signup this address has had: until it is built, an empty user_roles
  // means "finish my signup" (#765).
  const { error: updateErr } = await admin.auth.admin.updateUserById(user.id, {
    app_metadata: { [SIGNUP_ORG_PENDING]: data.orgName ? true : null },
  });
  // The marker only saves retyping a business name.
  if (updateErr) {
    console.error("signup account update failed", updateErr.code ?? updateErr.status);
  }
}

// Signup. The account cannot be signed in to until somebody opens the link
// sent to its address, so nothing here can claim an inbox the caller does not
// hold: not with an invitation to another business, and not without one.
export const registerAccount = createServerFn({ method: "POST" })
  .inputValidator((d) =>
    z
      .object({
        email: z.string().trim().email().max(255),
        // The same rules every password form shows and checks (#807).
        password: passwordSchema,
        // Absent for an invited teammate, who joins a business instead of
        // naming one.
        orgName: z.string().trim().min(1).max(120).optional(),
        displayName: z.string().trim().min(1).max(120),
        phone: z.string().trim().max(40).optional(),
        smsConsent: z.boolean().optional(),
        // The invitation link's token, when the person came from one. Only
        // carried back to the app in the confirmation link.
        inviteToken: z.string().min(10).max(200).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { createClient } = await import("@supabase/supabase-js");
    const { resolveSupabaseUrl } = await import("@/lib/supabase-url");
    const publicAuth = createClient(resolveSupabaseUrl(), process.env.SUPABASE_PUBLISHABLE_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { findAccountByEmail } = await import("@/lib/signup-account.server");
    const { isPasswordBreached } = await import("@/lib/password-breach");
    await signUpUnconfirmed(publicAuth, supabaseAdmin, data, {
      findAccount: (email) => findAccountByEmail(email),
      isBreached: (password) => isPasswordBreached(password),
    });
    return { ok: true, confirmEmail: true };
  });

/**
 * Clear the signup marker for an account that has a membership (#765).
 *
 * Most joins clear it where they happen (bootstrapOrganization,
 * acceptPlatformInvite). An invitation accepted by the database function
 * cannot write app_metadata, so the first sign-in that finds a membership
 * settles it here. Only ever clears, and only for the caller, and only once
 * the service role has seen the membership itself.
 */
export const settleSignupMarker = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data } = await (supabaseAdmin as any)
      .from("user_roles")
      .select("organization_id")
      .eq("user_id", context.userId)
      .limit(1);
    if (!data?.length) return { cleared: false };
    const { clearSignupMarker } = await import("@/lib/signup-marker");
    await clearSignupMarker(supabaseAdmin, context.userId);
    return { cleared: true };
  });

/**
 * Give up the caller's own membership of the business that turned them off
 * (#765), so the address can start a business of its own or join another.
 * As the caller, never the service role: the database function acts only for
 * auth.uid(), refuses anybody who is on, and keeps their staff row and its
 * history. Says nothing about the business beyond what /access-off already
 * showed them.
 */
export const leaveBusinessIWasTurnedOffIn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { error } = await (context.supabase as any).rpc("leave_business_i_was_turned_off_in");
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// Mint a verification token and queue the email (same Resend queue the auth
// emails ride). Callable again to re-send.
export const sendEmailVerification = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    const { data: role } = await supabase
      .from("user_roles")
      .select("organization_id")
      .eq("user_id", userId)
      .maybeSingle();
    if (!role) throw new Error("No organization for user");
    const { data: userData } = await supabase.auth.getUser();
    const email = userData.user?.email;
    if (!email) throw new Error("No email on account");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: row, error } = await (supabaseAdmin as any)
      .from("email_verifications")
      .insert({ organization_id: role.organization_id, user_id: userId, email })
      .select("token")
      .single();
    if (error) throw new Error(error.message);

    const link = `${appUrl()}/api/public/verify-email?token=${row.token}`;
    const messageId = crypto.randomUUID();
    const html = `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:24px;">
        <h2 style="margin:0 0 12px;">Verify your email</h2>
        <p style="color:#444;">Confirm this address to unlock payments (Stripe) on your HoundStack workspace. This link is good for 7 days.</p>
        <p style="margin:24px 0;"><a href="${link}" style="background:#2563eb;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600;">Verify email</a></p>
        <p style="color:#888;font-size:12px;">Or paste this link into your browser:<br>${link}</p>
      </div>`;
    await (supabaseAdmin as any).from("email_send_log").insert({
      message_id: messageId,
      template_name: "verify_email",
      recipient_email: email,
      status: "pending",
    });
    const { error: qErr } = await (supabaseAdmin as any).rpc("enqueue_email", {
      queue_name: "auth_emails",
      payload: {
        message_id: messageId,
        to: email,
        from: "HoundStack <noreply@notify.houndstack.com>",
        sender_domain: "notify.houndstack.com",
        subject: "Verify your email",
        html,
        text: `Verify your email to unlock payments on your HoundStack workspace: ${link}`,
        purpose: "transactional",
        label: "verify_email",
        queued_at: new Date().toISOString(),
      },
    });
    if (qErr) throw new Error("Couldn't queue the verification email. Try again.");
    return { ok: true };
  });
