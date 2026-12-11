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

/** Any `scheme://` address, cut to the scheme and host. The scheme is bounded
 *  (32 characters): unbounded, a long input of letters and dots with no `://`
 *  rescans to its end from every position, which is quadratic (2s at 50k). The second userinfo
 *  form covers a password with an unencoded `/` in it. */
const URL_IN_TEXT =
  /\b([a-z][a-z0-9+.-]{0,31}:\/\/)(?:[^\s/?#"']*@|[^\s/@"':]*:(?!\d+(?:[/?#\s"']|$))[^\s@"']*@)?([^\s/?#"']+)[^\s"']*/gi;

/** Dates are split out first, so one is never read as part of a phone number. */
const ISO_DATE = /((?<!\d)\d{4}-\d{2}-\d{2}(?!\d))/;

const maskPhonesIn = (text: string) =>
  text
    .split(ISO_DATE)
    .map((part, i) =>
      i % 2 ? part : part.replace(/\+?\(?\d(?:[\s().-]{0,2}\d){6,}/g, (m) => maskPhone(m)!),
    )
    .join("");

/** An email address, wherever a provider quoted one back. Done after the web
 *  addresses, whose own user@ part is already cut. Every quantifier is
 *  bounded (RFC limits): an unbounded one rescans the rest of a long input
 *  from every position when there is no @, which is quadratic. */
const EMAIL_IN_TEXT = /[\w.+%'-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}/g;

/** An error as an admin may read it. Provider errors quote what they were
 *  sent, so web addresses are cut to the host, keys and long ids are removed,
 *  email addresses are removed and phone numbers are masked. */
export function safeReason(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const text = maskPhonesIn(
    raw
      .replace(URL_IN_TEXT, "$1$2")
      .replace(EMAIL_IN_TEXT, "[removed]")
      .replace(/\bBearer\s+\S+/gi, "Bearer [removed]")
      .replace(/\b(Authorization["']?\s*[:=]\s*["']?Basic)\s+[^\s"',;]+/gi, "$1 [removed]")
      .replace(
        /\b((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|client[_-]?secret|secret|password)=)[^\s"'&,;]+/gi,
        "$1[removed]",
      )
      .replace(/\beyJ[\w-]+(?:\.[\w-]+)*/g, "[removed]")
      .replace(/\b(?:sk|rk|pk|whsec|sb_secret|sb_publishable|re|SG)[_.][\w.-]{8,}/g, "[removed]")
      .replace(/\b(?=[\w-]*\d)[\w-]{24,}/g, "[removed]"),
  );
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

/** A failed webhook stores the receiver's reply after the status code, and a
 *  receiver may echo the whole event back. Only the code is shown. */
export function webhookReason(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return /^HTTP \d{3}/.exec(raw)?.[0] ?? safeReason(raw);
}
