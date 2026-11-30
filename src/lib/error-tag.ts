/**
 * What may be logged about a failure on a path that handles email addresses:
 * the error's code or HTTP status, never its text. A database or mail
 * provider's message can quote the address it failed on.
 */
export function errorTag(error: unknown): string {
  const e = (error ?? {}) as { code?: unknown; status?: unknown };
  if (typeof e.code === "string" && /^[A-Za-z0-9_]{1,60}$/.test(e.code)) return e.code;
  if (typeof e.status === "number") return String(e.status);
  return "unknown";
}

/** An account lookup that could not tell (lib/signup-account.server.ts). The
 *  message is fixed text and at most a status number, so it is safe to log. */
export class AccountLookupError extends Error {
  name = "AccountLookupError";
}
