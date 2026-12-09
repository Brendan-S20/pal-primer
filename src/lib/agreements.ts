// Client agreements and waivers: the business's own terms, signed in the
// portal (20261208210000). No server code here, so every screen and test can
// import it.
import { z } from "zod";

export const AGREEMENT_TITLE_MAX = 120;
export const AGREEMENT_BODY_MAX = 20000;
export const SIGNER_NAME_MAX = 120;

export type Agreement = {
  id: string;
  title: string;
  body: string;
  version: number;
  required: boolean;
  active: boolean;
};

export type SignedCopy = {
  id: string;
  agreementId: string;
  version: number;
  title: string;
  body: string;
  bodySha256: string;
  signerName: string;
  signedAt: string;
};

export const agreementInput = z.object({
  id: z.string().uuid().optional(),
  title: z.string().trim().min(1, "Give it a title").max(AGREEMENT_TITLE_MAX),
  body: z
    .string()
    .max(AGREEMENT_BODY_MAX)
    .refine((v) => v.trim().length > 0, "Add the text"),
  required: z.boolean(),
  active: z.boolean(),
});

export const signInput = z.object({
  token: z.string().uuid(),
  agreementId: z.string().uuid(),
  version: z.number().int().min(1),
  name: z.string().trim().min(2, "Type your full name").max(SIGNER_NAME_MAX),
  agreed: z.literal(true),
});

export const toAgreement = (r: any): Agreement => ({
  id: r.id,
  title: r.title,
  body: r.body,
  version: r.version,
  required: r.required_before_first_visit === true,
  active: r.active === true,
});

export const toSignedCopy = (r: any): SignedCopy => ({
  id: r.id,
  agreementId: r.agreement_id,
  version: r.version,
  title: r.title,
  body: r.body,
  bodySha256: r.body_sha256,
  signerName: r.signer_name,
  signedAt: r.signed_at,
});

/** Active agreements whose CURRENT version has no signed copy. A new wording
 *  asks again; the old copy stays as it was. */
export function unsigned(
  agreements: Agreement[],
  signed: { agreementId: string; version: number }[],
): Agreement[] {
  const have = new Set(signed.map((s) => `${s.agreementId}:${s.version}`));
  return agreements.filter((a) => a.active && !have.has(`${a.id}:${a.version}`));
}

/** The tables arrive with a migration that is applied by hand, after the code. */
export function agreementsNotSetUp(error: { code?: string | null } | null | undefined): boolean {
  return !!error && ["42P01", "PGRST205", "PGRST202"].includes(error.code ?? "");
}

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

/** A signed copy as a page of its own, for printing. */
export function signedCopyHtml(copy: SignedCopy, clientName: string, signedOn: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(copy.title)}</title>
<style>
  body { font-family: Georgia, 'Times New Roman', serif; margin: 0.75in; color: #111; }
  h1 { font-size: 22px; }
  .text { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.5; }
  .signed { margin-top: 28px; border-top: 1px solid #111; padding-top: 12px; }
  .ref { font-size: 11px; color: #555; overflow-wrap: anywhere; }
</style></head><body>
<h1>${esc(copy.title)}</h1>
<div class="text">${esc(copy.body)}</div>
<div class="signed">
  <p>Signed by <strong>${esc(copy.signerName)}</strong> on ${esc(signedOn)}</p>
  <p>Client: ${esc(clientName)}</p>
  <p class="ref">Version ${copy.version}. SHA-256 of the text: ${esc(copy.bodySha256)}</p>
</div>
</body></html>`;
}
