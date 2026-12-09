// Server-only. `admin` is the service role, so every query here names the
// session's own client and business.
import {
  agreementsNotSetUp,
  toAgreement,
  toSignedCopy,
  unsigned,
  type Agreement,
  type SignedCopy,
} from "@/lib/agreements";

type Session = { clientId: string; organizationId: string };

export async function loadPortalAgreements(
  admin: unknown,
  session: Session,
): Promise<{ unsigned: Agreement[]; signed: SignedCopy[] }> {
  const db = admin as any;
  const [agreements, signed] = await Promise.all([
    db
      .from("client_agreements")
      .select("id, organization_id, title, body, version, required_before_first_visit, active")
      .eq("organization_id", session.organizationId)
      .eq("active", true)
      .order("created_at", { ascending: true }),
    db
      .from("agreement_signatures")
      .select(
        "id, client_id, agreement_id, version, title, body, body_sha256, signer_name, signed_at",
      )
      .eq("organization_id", session.organizationId)
      .eq("client_id", session.clientId)
      .order("signed_at", { ascending: false }),
  ]);
  for (const r of [agreements, signed]) {
    if (agreementsNotSetUp(r.error)) return { unsigned: [], signed: [] };
    if (r.error) throw new Error("We couldn't load your agreements. Try again in a minute.");
  }
  const copies: SignedCopy[] = (signed.data ?? []).map(toSignedCopy);
  return { signed: copies, unsigned: unsigned((agreements.data ?? []).map(toAgreement), copies) };
}

const REFUSALS: Record<string, string> = {
  AGREEMENT_CHANGED: "The wording changed while you were reading. Read it again, then sign.",
  AGREEMENT_UNAVAILABLE: "This agreement is no longer asking for a signature.",
  AGREEMENT_NAME: "Type your full name.",
};

export async function signFromPortal(
  admin: unknown,
  session: Session,
  input: {
    agreementId: string;
    version: number;
    name: string;
    ip: string | null;
    userAgent: string | null;
  },
) {
  // The database takes the wording from its own row and refuses another
  // business's agreement or an out-of-date version.
  const { error } = await (admin as any).rpc("portal_sign_agreement", {
    _client_id: session.clientId,
    _agreement_id: input.agreementId,
    _version: input.version,
    _signer_name: input.name,
    _ip: input.ip,
    _user_agent: input.userAgent,
  });
  if (error) {
    throw new Error(REFUSALS[error.message] ?? "We couldn't save your signature. Try again.");
  }
  return { ok: true as const };
}
