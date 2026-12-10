import { readableError } from "@/lib/readable-error";

/**
 * The toast for "Pause all services" when a call failed part-way (#1331).
 * The server's own sentence follows the colon, without its final period so
 * ours does not double it. When there is no sentence of its own (empty or a
 * validation dump) the ": ..." part is left out; no generic fallback is added.
 */
export function pauseAllFailedMessage(err: unknown): string {
  const detail = readableError(err, "").trim().replace(/\.$/, "");
  return `Some services may not have paused${detail ? `: ${detail}` : ""}. Check the Services tab.`;
}
