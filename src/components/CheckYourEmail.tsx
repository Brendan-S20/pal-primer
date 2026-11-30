import { Link } from "@tanstack/react-router";
import { MailCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { rememberSignInStep } from "@/lib/sign-in-handoff";

/**
 * Where signup stops until the address is proved.
 *
 * Drawn the same for every address, because the server says the same thing for
 * every address: it must not tell somebody who typed another person's email
 * whether that person has an account. So it cannot promise an email arrived,
 * and it says what to do when none does.
 */
export function CheckYourEmail({ email, inviteToken }: { email: string; inviteToken?: string }) {
  const address = email.trim();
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
