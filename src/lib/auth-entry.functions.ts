import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { appOrigin } from "@/lib/app-origin";
import { AccountLookupError, errorTag, writeRefused } from "@/lib/error-tag";
import { requestPasswordReset, type ResetErrorLike } from "@/lib/password-recovery";
import { SIGNUP_LINK_SENT_AT, SIGNUP_ORG_PENDING } from "@/lib/signup-marker";
import type { AccountAtAddress } from "@/lib/signup-account.server";
import {
  LEAKED_PASSWORD_REASON,
  passwordRejectionMessage,
  passwordSchema,
} from "@/lib/password-policy";
import { saveNotFinished } from "@/lib/portal-error";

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

// Get started's first step asked this about a password (#807). Sign-up takes
// none now, so no page calls it. It stays for tabs and app builds loaded
// before. It adds the one rule only a server can check, the leaked-password
// list the auth server also consults.
//
// Anonymous on purpose: nobody is signed in yet. It reads nothing and writes
// nothing; the password is not stored or logged, and only a five-character
// hash prefix leaves this server (lib/password-breach.ts). "Couldn't tell" is
// `ok: true`.
export const checkNewPassword = createServerFn({ method: "POST" })
  // The shared rules (lib/password-policy.ts). Those forms sent only a
  // password that passes them.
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

export type SignupDetails = {
  email: string;
  orgName?: string;
  displayName: string;
  phone?: string;
  smsConsent?: boolean;
};

/** After a set-password link goes to an address, further signups for it send
 *  nothing for this long. Without it, each one would end the link already in
 *  the inbox and spend the project's hourly email limit. */
export const SIGNUP_LINK_QUIET_MS = 10 * 60_000;

export type SignupChecks = {
  /** The account holding an address, null when there is none. Throws when it
   *  cannot tell. */
  findAccount: (email: string) => Promise<AccountAtAddress | null>;
  now?: () => number;
};

/** What is typed at signup and kept on the account for the first sign-in
 *  (lib/ensure-workspace.ts). */
function typedDetails(data: SignupDetails) {
  return {
    org_name: data.orgName || null,
    display_name: data.displayName,
    phone: data.phone || null,
    sms_consent: data.smsConsent && data.phone ? true : null,
  };
}

const NO_DETAILS = { org_name: null, display_name: null, phone: null, sms_consent: null };

type LinkSend = "sent" | "just-sent" | "limited" | "failed";

/** The only email a signup sends. Opening it proves the inbox; the password is
 *  chosen after that, on /reset-password. */
async function sendSetPasswordLink(auth: any, email: string): Promise<LinkSend> {
  let error: ResetErrorLike = {};
  const asked = await requestPasswordReset(auth, email, `${appUrl()}/reset-password`, (e) => {
    error = e ?? {};
  });
  if (asked.ok) return "sent";
  // The auth server's gap between two emails to one address: one just went.
  if (/for security purposes/i.test((error as ResetErrorLike).message ?? "")) return "just-sent";
  console.error("signup set-password email failed", errorTag(error));
  return (error as ResetErrorLike).status === 429 ? "limited" : "failed";
}

const sendFailure = (sent: LinkSend) =>
  new Error(sent === "limited" ? SIGNUP_EMAIL_LIMITED : SIGNUP_FAILED);

/** Addresses being sent another link right now, so signups arriving together
 *  share one email. This server instance only. */
const resending = new Map<string, Promise<void>>();

function resendOnce(
  auth: any,
  admin: any,
  data: SignupDetails,
  account: AccountAtAddress,
  now: number,
): Promise<void> {
  const running = resending.get(account.id);
  if (running) return running;
  const started = signUpAgain(auth, admin, data, account, now).finally(() =>
    resending.delete(account.id),
  );
  resending.set(account.id, started);
  return started;
}

/**
 * A signup for an address still waiting to be confirmed. Nothing tells the two
 * apart, so neither is believed: when this one typed something different, the
 * details kept on the account are dropped, and the first sign-in asks again.
 * There is no password to choose between. The auth server removes any password
 * an unconfirmed account holds (one set by calling it directly, say) in the
 * same step in which a set-password link confirms the address.
 */
async function signUpAgain(
  auth: any,
  admin: any,
  data: SignupDetails,
  account: AccountAtAddress,
  now: number,
): Promise<void> {
  const kept = account.user_metadata ?? {};
  const typed = typedDetails(data);
  const keys = Object.keys(NO_DETAILS) as (keyof typeof NO_DETAILS)[];
  const holdsDetails = keys.some((k) => (kept[k] ?? null) !== null);
  const differs = holdsDetails && keys.some((k) => (kept[k] ?? null) !== typed[k]);
  const sentAt = Date.parse(String(account.app_metadata?.[SIGNUP_LINK_SENT_AT] ?? ""));
  const quiet = now - sentAt < SIGNUP_LINK_QUIET_MS;
  if (quiet && !differs) return;

  const { error: updateErr } = await admin.auth.admin.updateUserById(account.id, {
    ...(differs ? { user_metadata: NO_DETAILS } : {}),
    app_metadata: {
      ...(differs ? { [SIGNUP_ORG_PENDING]: null } : {}),
      // Noted before the email goes, so a signup arriving meanwhile sends none.
      ...(quiet ? {} : { [SIGNUP_LINK_SENT_AT]: new Date(now).toISOString() }),
    },
  });
  if (updateErr) {
    console.error("signup account update failed", errorTag(updateErr));
    throw new Error(SIGNUP_FAILED);
  }
  if (quiet) return;

  const sent = await sendSetPasswordLink(auth, data.email);
  if (sent === "sent" || sent === "just-sent") return;
  // No email went: the next try must be able to send one.
  const { error } = await admin.auth.admin.updateUserById(account.id, {
    app_metadata: { [SIGNUP_LINK_SENT_AT]: null },
  });
  if (error) console.error("signup account update failed", errorTag(error));
  throw sendFailure(sent);
}

/**
 * Start an account that has no password, and email its owner a link to set one.
 * Until somebody opens that link nobody can sign in, so no password exists
 * before the inbox is proved.
 *
 * Returns nothing, and says nothing different for an address that has an
 * account, an invitation, or neither. No invitation token goes in the email:
 * the browser keeps it (lib/ensure-workspace.ts), and anybody else opens the
 * invitation link again. A token in an email somebody else asked for would
 * join its reader to that sender's business.
 *
 * @param auth a client holding the public key, so the project's email limits
 *   apply to what is sent.
 * @param admin the service-role client.
 */
export async function signUpUnconfirmed(
  auth: any,
  admin: any,
  data: SignupDetails,
  { findAccount, now = Date.now }: SignupChecks,
): Promise<void> {
  const lookUp = async () => {
    try {
      return await findAccount(data.email);
    } catch (e) {
      console.error(
        "signup account lookup failed",
        e instanceof AccountLookupError ? e.message : errorTag(e),
      );
      throw new Error(SIGNUP_FAILED);
    }
  };
  const forExisting = async (account: AccountAtAddress) => {
    // A confirmed account is left alone, and sent nothing.
    if (!account.email_confirmed_at) await resendOnce(auth, admin, data, account, now());
  };

  const before = await lookUp();
  if (before) return forExisting(before);

  const { data: made, error } = await admin.auth.admin.createUser({
    email: data.email,
    // Only the emailed link confirms it. No password: see above.
    email_confirm: false,
    user_metadata: typedDetails(data),
    // app_metadata, which the person cannot write. A business was named, so
    // until it is built an empty user_roles means "finish my signup" (#765).
    app_metadata: {
      ...(data.orgName ? { [SIGNUP_ORG_PENDING]: true } : {}),
      [SIGNUP_LINK_SENT_AT]: new Date(now()).toISOString(),
    },
  });
  const id: string | undefined = made?.user?.id;
  if (error || !id) {
    // Another signup may have created it since the look above.
    const since = await lookUp();
    if (since) return forExisting(since);
    console.error("signup failed", errorTag(error));
    throw new Error(SIGNUP_FAILED);
  }

  const sent = await sendSetPasswordLink(auth, data.email);
  if (sent === "sent" || sent === "just-sent") return;
  // An account nobody was told about is removed, so a refused email leaves
  // nothing behind and the next try starts over.
  const { error: removeErr } = await admin.auth.admin.deleteUser(id);
  if (removeErr) {
    console.error("signup account removal failed", errorTag(removeErr));
    const { error: clearErr } = await admin.auth.admin.updateUserById(id, {
      app_metadata: { [SIGNUP_LINK_SENT_AT]: null },
    });
    if (clearErr) console.error("signup account update failed", errorTag(clearErr));
  }
  throw sendFailure(sent);
}

// Signup. It takes no password: the person sets one from the emailed link, so
// nothing here can claim an inbox the caller does not hold. A page loaded
// before this change still sends a password and an invitation token; both are
// dropped.
export const registerAccount = createServerFn({ method: "POST" })
  .inputValidator((d) =>
    z
      .object({
        email: z.string().trim().email().max(255),
        // Absent for an invited teammate, who joins a business instead of
        // naming one.
        orgName: z.string().trim().min(1).max(120).optional(),
        displayName: z.string().trim().min(1).max(120),
        phone: z.string().trim().max(40).optional(),
        smsConsent: z.boolean().optional(),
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
    await signUpUnconfirmed(publicAuth, supabaseAdmin, data, {
      findAccount: (email) => findAccountByEmail(email),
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
    if (error) throw writeRefused(error, "leaveBusinessIWasTurnedOffIn");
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
    if (error) throw saveNotFinished("sendEmailVerification", error);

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
