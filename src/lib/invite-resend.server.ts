import { writeRefused } from "@/lib/error-tag";
// The one renew-and-resend for a pending org invite. It lived in
// users.functions.ts; #1105 needs the same thing for a franchise location's
// invites, so it moved here rather than being written twice. Server only: it
// reads the token and sends mail.

/** The link an owner can copy and send by hand when the email does not go
 *  out, or goes to spam. Same page the email links to. */
export async function inviteLink(token: string): Promise<string> {
  const { appUrl } = await import("@/lib/app-origin");
  return appUrl(`/invite/${encodeURIComponent(token)}`);
}

/**
 * Renew a pending invite to a full lifetime and email its link again. Shared
 * by Resend and by Send invite for an address that already has a pending
 * invite under the same role (R2-32): that is a resend, not a new link. Also
 * the franchise owner's Resend for a location's invite (#1105), which passes
 * the service-role client after checking the location is its own.
 */
export async function renewAndResend(
  supabase: any,
  orgId: string,
  invite: { id: string; email: string; role: string; token: string; expires_at: string | null },
): Promise<{ emailSent: boolean; expiresAt: string; link: string }> {
  // Renew to a full lifetime, the same 14 days a new invite gets, and never
  // earlier than it already had: this used to set now + 7 days, so pressing
  // Resend on a day-old invite took a week off it (gaps-r2-10).
  const { resentInviteExpiry } = await import("@/lib/invite-copy");
  const expiresAt = resentInviteExpiry(invite.expires_at);
  const { error: renewError } = await supabase
    .from("org_invites")
    .update({ expires_at: expiresAt })
    .eq("id", invite.id)
    .eq("organization_id", orgId);
  if (renewError) throw writeRefused(renewError, "renewAndResend");

  const { data: org } = await supabase
    .from("organizations")
    .select("name")
    .eq("id", orgId)
    .maybeSingle();
  // The token matters most on THIS path: resend is what somebody presses when
  // the first email did not arrive, and an invitee whose account already
  // existed can only join through the link.
  const { sendInviteEmail } = await import("@/lib/invite-email.server");
  const emailSent = await sendInviteEmail(
    (org as any)?.name ?? "HoundStack",
    invite.email,
    invite.role,
    invite.token,
  );
  return { emailSent, expiresAt, link: await inviteLink(invite.token) };
}
