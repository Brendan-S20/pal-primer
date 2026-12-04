import { Link } from "@tanstack/react-router";
import { Building2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { APP_NAME } from "@/lib/scoop";

/**
 * What /no-workspace shows a visitor who holds no session at all (a bookmark,
 * a stale tab, a signed-out reload). The signed-in card says "This account is
 * signed in" and offers a business form whose submit just bounces to /auth, so
 * a signed-out visitor got a false sentence and a dead-end form.
 */
export function NoWorkspaceSignedOut() {
  return (
    <div className="rounded-lg border bg-card p-(--card-pad) text-center">
      <Building2 className="mx-auto h-8 w-8 text-muted-foreground shrink-0" />
      <h1 className="mt-3 text-lg font-semibold">You&apos;re signed out</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Sign in to {APP_NAME} to open your workspace or set up a new one.
      </p>
      <div className="mt-5 flex flex-col gap-2">
        <Button asChild>
          <Link to="/auth">Sign in</Link>
        </Button>
      </div>
    </div>
  );
}
