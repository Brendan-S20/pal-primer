// The Team page's "Pending invites" list, kept right after Send invite (#1271).
//
// Send invite refetched the list, but the row only appeared once that read came
// back, and a read that landed before the new row was visible left the section
// out until a reload. The send already knows the row it made, so it goes into
// the list at once and the refetch that follows reconciles it with the server.

export type InviteListRow = {
  id: string;
  email: string;
  role: string;
  status: string;
  created_at: string;
  expires_at: string | null;
  accepted_at: string | null;
  invitee_name: string | null;
  link: string | null;
};

type InviteList = { invites?: InviteListRow[] } | undefined;

/** The invite just sent, first in the list, replacing any row with its id.
 *  Never drops a row the list already had. */
export function withSentInvite(old: InviteList, row: InviteListRow): { invites: InviteListRow[] } {
  const rest = (old?.invites ?? []).filter((i) => i.id !== row.id);
  return { ...(old ?? {}), invites: [row, ...rest] };
}
