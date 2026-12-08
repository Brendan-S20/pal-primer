// Platform > Sends & jobs (#1129 item 6): what the page may show.
// Pure, so the masking rules can be tested on their own.

export const JOB_SOURCES = [
  { id: "email", label: "Emails" },
  { id: "text", label: "Texts" },
  { id: "webhook", label: "Webhooks" },
  { id: "stripe", label: "Stripe events" },
  { id: "accounting", label: "QuickBooks sync" },
  { id: "routing", label: "Routing runs" },
  { id: "receptionist", label: "AI receptionist" },
] as const;

export type JobSource = (typeof JOB_SOURCES)[number]["id"];

export const JOB_PAGE_SIZE = 50;

export type JobRow = {
  id: string;
  at: string;
  org: string | null;
  what: string;
  /** An email address, or a phone number masked to its last four digits. */
  to: string | null;
  status: string;
  why: string | null;
};

export type JobPage = { rows: JobRow[]; total: number; page: number };

export function maskPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  return digits.length > 4 ? `•••• ${digits.slice(-4)}` : "••••";
}

export function addressOnly(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return /[^\s<>",;]+@[^\s<>",;]+/.exec(raw)?.[0] ?? null;
}

/** An error as an admin may read it. Provider errors quote what they were
 *  sent, so web addresses are cut to the host, keys and long ids are removed,
 *  and phone numbers are masked. */
export function safeReason(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const text = raw
    .replace(/\b(https?:\/\/)(?:[^\s/@]+@)?([^\s/?#"']+)[^\s"']*/gi, "$1$2")
    .replace(/\bBearer\s+\S+/gi, "Bearer [removed]")
    .replace(/\beyJ[\w-]+(?:\.[\w-]+)*/g, "[removed]")
    .replace(/\b(?:sk|rk|pk|whsec|sb_secret|sb_publishable|re|SG)[_.][\w.-]{8,}/g, "[removed]")
    .replace(/\b(?=[\w-]*\d)[\w-]{24,}/g, "[removed]")
    .replace(/\+?\(?\d(?:[\s().-]{0,2}\d){6,}/g, (m) =>
      /^\d{4}-\d{2}-\d{2}/.test(m) ? m : maskPhone(m)!,
    );
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

/** A failed webhook stores the receiver's reply after the status code, and a
 *  receiver may echo the whole event back. Only the code is shown. */
export function webhookReason(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return /^HTTP \d{3}/.exec(raw)?.[0] ?? safeReason(raw);
}
