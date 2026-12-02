import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { MailCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { rememberSignInStep } from "@/lib/sign-in-handoff";
import { SIGNUP_EMAIL_LIMITED } from "@/lib/auth-entry.functions";

/** How long after a link is sent before another can be asked for (#1137).
 *  The server sends nothing for an address it sent a link to in the last ten
 *  minutes (SIGNUP_LINK_QUIET_MS in lib/auth-entry.functions.ts), and says so
 *  to nobody, because it says the same for every address. A button that came
 *  back sooner would report a send that never happened. */
export const RESEND_AFTER_SENT_MS = 10 * 60_000;
/** After a send that failed, the server sent nothing and kept no mark, so the
 *  next try may send; this only keeps the button from being pressed in a loop. */
export const RESEND_AFTER_FAILED_MS = 60_000;

export const RESEND_SENT_MESSAGE =
  "We asked for a new link. It can take a few minutes to arrive, so check spam too.";
export const RESEND_FAILED_MESSAGE = "We couldn't send another link just now.";

/** "9:05" for the time left before another link can be asked for. */
export function formatWait(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * Where signup stops until the address is proved.
 *
 * Drawn the same for every address, because the server says the same thing for
 * every address: it must not tell somebody who typed another person's email
 * whether that person has an account. So it cannot promise an email arrived,
 * and it says what to do when none does.
 *
 * `onResend` asks for the link again through the same path that sent the
 * first one (registerAccount), so the same limits apply (#1137).
 */
export function CheckYourEmail({
  email,
  inviteToken,
  onResend,
}: {
  email: string;
  inviteToken?: string;
  onResend?: () => Promise<unknown>;
}) {
  const address = email.trim();
  // The first link went just before this screen was drawn.
  const [availableAt, setAvailableAt] = useState(() => Date.now() + RESEND_AFTER_SENT_MS);
  const [now, setNow] = useState(() => Date.now());
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const waiting = now < availableAt;

  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [waiting]);

  const resend = async () => {
    if (!onResend || sending || waiting) return;
    setSending(true);
    setResult(null);
    try {
      await onResend();
      setResult({ ok: true, message: RESEND_SENT_MESSAGE });
      setAvailableAt(Date.now() + RESEND_AFTER_SENT_MS);
    } catch (err) {
      // The server's own words only when they are about sending; its general
      // failure talks about creating the account, which this is not.
      const limited = err instanceof Error && err.message === SIGNUP_EMAIL_LIMITED;
      setResult({
        ok: false,
        message: limited ? SIGNUP_EMAIL_LIMITED : `${RESEND_FAILED_MESSAGE} Try again in a minute.`,
      });
      setAvailableAt(Date.now() + RESEND_AFTER_FAILED_MS);
    } finally {
      setNow(Date.now());
      setSending(false);
    }
  };

  return (
    <div className="space-y-3" data-check-email>
      <MailCheck className="h-6 w-6 shrink-0 text-primary" aria-hidden="true" />
      <h1 className="text-lg font-semibold">Check your email</h1>
      <p className="break-words text-sm text-muted-foreground">
        Open the link we send to <span className="font-medium text-foreground">{address}</span> to
        set your password and finish signing up. Open it on this device if you can.
      </p>
      {inviteToken && (
        <p className="text-sm text-muted-foreground">
          On another device? After you set your password, open your invitation link again to join.
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        No email after a few minutes? Check spam. If you already have a HoundStack login, we don't
        send one: sign in, or use Forgot password?
      </p>
      {onResend && (
        <div className="space-y-2">
          <Button
            type="button"
            variant="secondary"
            className="w-full"
            disabled={sending || waiting}
            onClick={resend}
            data-resend-link
          >
            {sending
              ? "Sending…"
              : waiting
                ? `Send the link again in ${formatWait(availableAt - now)}`
                : "Send the link again"}
          </Button>
          <p
            role="status"
            aria-live="polite"
            className={
              result
                ? `break-words text-sm ${result.ok ? "text-muted-foreground" : "text-destructive"}`
                : "sr-only"
            }
            data-resend-result={result ? (result.ok ? "sent" : "failed") : undefined}
          >
            {result?.message ?? ""}
          </p>
        </div>
      )}
      <Button asChild variant="outline" className="w-full">
        <Link
          to="/auth"
          search={(inviteToken ? { invite: inviteToken } : {}) as never}
          onClick={() => rememberSignInStep(address)}
        >
          Go to sign in
        </Link>
      </Button>
    </div>
  );
}
