// What the owner is told about verifying their email (#776).
//
// Signup queues a verification link (finish-signup.ts, sendEmailVerification)
// and used to say nothing about it. Setup step 6 then told the owner to "open
// the link we sent when you signed up": a promise about an email they were
// never told about, which may never have arrived. Both sides now say only
// what the app actually did.

/** Setup step 6, for an owner whose email is not verified yet. Leads with
 *  the send button beside it; claims no earlier send. */
export const SETUP_VERIFY_EMAIL_FIRST =
  "First, verify your email. Stripe cannot pay you until your address is confirmed. Send yourself a link, then open it from your inbox.";

/** The note at the end of signup, from whether queueing the link worked. */
export function signupVerifyNotice(email: string, sent: boolean): string {
  return sent
    ? `We sent a link to ${email} to verify your address. You need it before you can take payments. Payments can send another.`
    : `We could not send a link to verify ${email} yet. You need it before you can take payments, and Payments can send it.`;
}

/** Wrap the verify send so the signup notice is decided by the send's OWN
 *  settlement, not by a flag read after finishSignup returns. finishSignup
 *  may start the send and not wait for it (#824), so anything read right
 *  after it would still say "not sent". A failure is passed on unchanged, so
 *  the caller still logs it. */
export function sendWithVerifyNotice(
  send: () => Promise<unknown>,
  email: string,
  notify: (message: string) => void,
): () => Promise<void> {
  return () =>
    send().then(
      () => notify(signupVerifyNotice(email, true)),
      (e: unknown) => {
        notify(signupVerifyNotice(email, false));
        throw e;
      },
    );
}

/** The "Get paid" step's line, on setup step 6 and the dashboard's Get started
 *  card (#1228). Only an unverified owner is told to verify first. */
export function payoutsStepDescription(emailVerified: boolean): string {
  const verifyFirst = emailVerified ? "" : "Verify your email first. ";
  return `Connect Stripe so clients can pay by card and the money lands in your bank. ${verifyFirst}You can do this later.`;
}

/** Whether the owner's address counts as verified (#1173). Two links confirm
 *  it: the app's own verify link sets organizations.email_verified_at, and the
 *  "Set your password" link Auth sends at signup sets the user's
 *  email_confirmed_at and nothing on the org. Reading only the first told an
 *  owner who had just opened the second to verify again. Either one counts. */
export function isEmailVerified(
  orgVerifiedAt: string | null | undefined,
  authConfirmedAt: string | null | undefined,
): boolean {
  return Boolean(orgVerifiedAt) || Boolean(authConfirmedAt);
}

/** The signed-in user's email_confirmed_at, or null when it cannot be read.
 *  The read is wrapped so a client without `.auth`, or a getUser that throws
 *  or rejects, means "not confirmed" and never breaks the caller (#1173). */
export async function readAuthConfirmedAt(client: unknown): Promise<string | null> {
  try {
    const auth = (client as { auth?: { getUser?: () => Promise<unknown> } } | null)?.auth;
    if (!auth || typeof auth.getUser !== "function") return null;
    const res = (await auth.getUser()) as {
      data?: { user?: { email_confirmed_at?: string | null } | null } | null;
    } | null;
    return res?.data?.user?.email_confirmed_at ?? null;
  } catch {
    return null;
  }
}
