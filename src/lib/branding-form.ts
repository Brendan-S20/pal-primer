// Settings → Branding: tidy what was typed, and say what is wrong with it in
// words, before it is sent. The server checks the same fields with zod, and a
// failed parse reaches the owner as the raw issue list.

import { z } from "zod";

export const LOGO_ADDRESS_PROBLEM =
  "Paste the full web address of the image, like https://your-company.com/logo.png";
export const LOGO_ADDRESS_TOO_LONG = "Keep the web address under 500 characters.";
export const COLOR_PROBLEM = "Enter a color code like #16a34a.";
export const EMAIL_PROBLEM = "Enter an email address like hello@your-company.com.";

/** The address as it will be saved: a bare domain gets https://. */
export function normalizeLogoUrl(raw: string): string {
  const text = raw.trim();
  if (!text || /^[a-z][a-z0-9+-]*:/i.test(text)) return text;
  const host = text.replace(/^\/\//, "").split(/[/?#]/)[0];
  // A file name ("logo.png") is not a domain, and nothing with a space is.
  const bare =
    /^[^\s@]+\.[a-z]{2,}(:\d+)?$/i.test(host) && !/\.(png|jpe?g|webp|gif|svg)$/i.test(host);
  return bare && !/\s/.test(text) ? `https://${text.replace(/^\/\//, "")}` : text;
}

export function logoUrlProblem(raw: string): string | null {
  const url = normalizeLogoUrl(raw);
  if (!url) return null;
  if (url.length > 500) return LOGO_ADDRESS_TOO_LONG;
  if (!/^https?:\/\/\S+$/i.test(url)) return LOGO_ADDRESS_PROBLEM;
  try {
    new URL(url);
    return null;
  } catch {
    return LOGO_ADDRESS_PROBLEM;
  }
}

/** The color as it will be saved: hex digits get their #. */
export function normalizeColor(raw: string): string {
  const text = raw.trim();
  return /^[0-9a-f]+$/i.test(text) ? `#${text}` : text;
}

export function colorProblem(raw: string): string | null {
  const color = normalizeColor(raw);
  return !color || /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color) ? null : COLOR_PROBLEM;
}

export function emailProblem(raw: string): string | null {
  const email = raw.trim();
  return !email || z.string().email().max(255).safeParse(email).success ? null : EMAIL_PROBLEM;
}

// A blocked Save can leave its message off screen (#1239): bring the field
// into view and put the cursor in it.
export function revealField(doc: Pick<Document, "getElementById">, id: string): void {
  const el = doc.getElementById(id);
  el?.scrollIntoView({ block: "center" });
  el?.focus({ preventScroll: true });
}
