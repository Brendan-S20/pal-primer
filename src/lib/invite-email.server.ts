// The invite email, extracted from users.functions.ts so more than one flow can
// send it.
//
// BUILD-6 needed it: provision_franchise_location writes org_invites rows in
// SQL and cannot send mail, so the franchise-location flow has to send the same
// email the teammate-invite flow does. Copying it would have given us two
// invite emails that drift — one saying "your role is assigned automatically",
// the other saying whatever the second author remembered.
//
// WHAT THE EMAIL CARRIES. Each invitation's own link, /invite/<token>. The
// link is how an invitee joins: registerAccount creates an account for an
// address with an open invitation only with that invitation's token (#1103),
// and the email path in accept_org_invite_for_current_user only accepts an
// invitation older than the account (20260825160000), so somebody who already
// had an account needs the link too. Every caller passes the token: the
// teammate invite and the franchise-location invite alike.
//
// #568: /auth used to send a new address to /get-started without the token,
// and Get started built a business without asking about invites, so the
// invitee became the owner of an empty business. Get started now joins the
// invitation by its token, and bootstrapOrganization refuses an address with
// a pending invitation.
//
// A send failure is logged rather than thrown, because the invitation and its
// link exist either way. Callers return the link and tell the user which
// addresses failed, because "we emailed them" and "we tried to email them" are
// different promises.

import { appUrl } from "@/lib/app-origin";
import { humanizeRole } from "@/lib/humanize";
import { errorTag } from "@/lib/error-tag";
export type InviteEmailResult = { email: string; sent: boolean };

/**
 * Best-effort. Returns whether the provider accepted it, so a caller can be
 * honest about which invitations actually went out.
 *
 * Returns false — not an error — when RESEND_API_KEY is unset, which is the
 * normal state in local development.
 */
export async function sendInviteEmail(
  orgName: string,
  email: string,
  role: string,
  // The invitation's token. Every caller has one; see the note at the top.
  // Without it the email falls back to a bare /auth link, which lets an
  // invitee in only by an account they made before being invited.
  token?: string,
): Promise<boolean> {
  try {
    const resendApiKey = process.env.RESEND_API_KEY;
    if (!resendApiKey) return false;
    // /invite/<token> names the business and the role before asking for
    // anything, then hands on to /auth?invite=, which keeps the token through
    // Get started and an OAuth round-trip (#568). Emails already sent with the
    // /auth?invite= link still work.
    const link = token ? appUrl(`/invite/${encodeURIComponent(token)}`) : appUrl("/auth");
    // "Technician", as the app says it everywhere, not the raw role "tech" (#1030).
    const label = humanizeRole(role);
    const React = await import("react");
    const { render } = await import("react-email");
    const { EMAIL_TEXT_OPTIONS } = await import("@/lib/email/plain-text");
    const { TeamInviteEmail } = await import("@/lib/email-templates/team-invite");
    const element = React.createElement(TeamInviteEmail, {
      orgName,
      email,
      roleLabel: label,
      link,
    });
    const html = await render(element);
    const text = await render(element, EMAIL_TEXT_OPTIONS);
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${resendApiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: `${orgName} <noreply@notify.houndstack.com>`,
        to: [email],
        subject: `You've been invited to join ${orgName}`,
        html,
        text,
      }),
    });
    // The old copy of this ignored the response entirely and reported success
    // for a 4xx. A rejected address is exactly the case a caller needs to know
    // about, so it is no longer swallowed.
    if (!res.ok) {
      console.error("invite email rejected", res.status, await res.text().catch(() => ""));
      return false;
    }
    return true;
  } catch (e) {
    console.error("invite email failed", errorTag(e));
    return false;
  }
}
