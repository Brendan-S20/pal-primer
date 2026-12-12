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

/** What a platform admin write throws when the database refused it (a
 *  constraint, a policy, a bad value). The database's own text is for the
 *  log, not the screen: readableError turns this code into the screen's own
 *  "not saved" sentence. */
export const WRITE_NOT_SAVED = "write_not_saved";

/** Logs a refused write by its code only and returns the error to throw. */
export function writeNotSaved(error: unknown, where: string): Error {
  console.error(`${where}: write refused`, errorTag(error));
  return new Error(WRITE_NOT_SAVED);
}

/** Postgres's and PostgREST's own wording: a constraint, a policy, a bad
 *  value, a missing column. A refusal the product raises in its own words (a
 *  plan gate, "A completion photo is required…") matches none of these. */
const DATABASE_OWN_TEXT: readonly RegExp[] = [
  /violates (?:unique|foreign key|check|not-null|exclusion) constraint/,
  /violates row-level security policy/,
  /^permission denied for /,
  /^null value in column /,
  /^duplicate key value /,
  /^invalid input (?:syntax|value) for /,
  /^value too long for type /,
  /out of range for type /,
  /^date\/time field value out of range/,
  /^(?:column|relation|function|type|schema|operator) .* does not exist/,
  /^malformed (?:array|record) literal/,
  /^record "[^"]+" has no field /,
  /^there is no unique or exclusion constraint matching/,
  /^more than one row returned by a subquery/,
  /^division by zero/,
  /^canceling statement due to /,
  /^could not serialize access /,
  /^deadlock detected/,
  /schema cache/,
  /^JSON object requested, /,
  /^Cannot coerce the result to a single JSON object/,
];

/** Raw text from in front of or beside the database: the auth server, the
 *  API gateway, an HTML error page, or a connection that broke (undici and
 *  Node codes). Never a sentence of ours. */
const SERVICE_OWN_TEXT: readonly RegExp[] = [
  /\bJWT\b/i,
  /Invalid API key/i,
  // Title case on purpose: these are HTTP's reason phrases.
  /Bad Gateway|Service Unavailable|Gateway Time-?out/,
  /^\s*</,
  /<html\b|<!DOCTYPE/i,
  /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR_[A-Z_]+)\b/,
  /fetch failed/i,
];

/** Postgres's statement and lock timeouts (see writeRefused). */
const DATABASE_TIMEOUT = /^canceling statement due to (?:statement|lock) timeout/;

/** A refusal by row-level security or a missing table grant: the caller's
 *  role may not make this change. serverErrorMessage reads it for its own
 *  "not allowed" sentence, so it survives writeRefused as a marker. */
const DATABASE_NOT_ALLOWED = /row-level security|^permission denied for (?:table|relation)/i;

/** WRITE_NOT_SAVED plus the reason: the role is not allowed. readableError
 *  still reads it as not saved (it matches WRITE_NOT_SAVED anywhere). */
export const WRITE_NOT_ALLOWED = `${WRITE_NOT_SAVED}: not_allowed`;

/** True for text that only the log may see: the database's own wording, or
 *  SERVICE_OWN_TEXT. */
export function isDatabaseOwnText(message: string): boolean {
  return [...DATABASE_OWN_TEXT, ...SERVICE_OWN_TEXT].some((re) => re.test(message));
}

/** What an office write throws when the database refused it. The product's
 *  own refusal keeps its words (readableError shows it as is); the database's
 *  own text is logged by code and becomes WRITE_NOT_SAVED, which readableError
 *  turns into the screen's "not saved" sentence. */
export function writeRefused(error: unknown, where: string): Error {
  const message = (error as { message?: unknown } | null)?.message;
  if (typeof message === "string" && message.trim() && !isDatabaseOwnText(message)) {
    return new Error(message);
  }
  // A statement or lock timeout is an answer that never came, not a refusal:
  // the offline queue (isTransportFailure) retries on "timeout" and gives up
  // on anything else. The screen still gets the not-saved line, because
  // readableError matches WRITE_NOT_SAVED anywhere in the message.
  // A gateway timeout or an aborted call is the same, and the queue already
  // retried those when their text came through.
  if (
    typeof message === "string" &&
    (DATABASE_TIMEOUT.test(message) ||
      (SERVICE_OWN_TEXT.some((re) => re.test(message)) && /timeout|abort/i.test(message)))
  ) {
    console.error(`${where}: write timed out`, errorTag(error));
    return new Error(`${WRITE_NOT_SAVED}: timeout`);
  }
  // A refusal by role: the screen has a sentence for it, which needs the
  // reason to survive. Logged by code only, like any other refused write.
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "42501" || (typeof message === "string" && DATABASE_NOT_ALLOWED.test(message))) {
    console.error(`${where}: write refused`, errorTag(error));
    return new Error(WRITE_NOT_ALLOWED);
  }
  return writeNotSaved(error, where);
}

/** readableError turns this code into the screen's own "didn't load"
 *  sentence. */
export const READ_NOT_LOADED = "read_not_loaded";

/** What an office read throws when the database refused or dropped it. Like
 *  writeRefused: a sentence the product raised itself is kept, the database's
 *  own text is logged by code and becomes READ_NOT_LOADED. */
export function readRefused(error: unknown, where: string): Error {
  const message = (error as { message?: unknown } | null)?.message;
  if (typeof message === "string" && message.trim() && !isDatabaseOwnText(message)) {
    return new Error(message);
  }
  console.error(`${where}: read refused`, errorTag(error));
  return new Error(READ_NOT_LOADED);
}

/** An account lookup that could not tell (lib/signup-account.server.ts). The
 *  message is fixed text and at most a status number, so it is safe to log. */
export class AccountLookupError extends Error {
  name = "AccountLookupError";
}
