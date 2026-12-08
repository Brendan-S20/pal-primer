import { createFileRoute } from "@tanstack/react-router";
import { RedirectFallback } from "@/components/RedirectFallback";

// Preferences (this phone or computer only) left Settings on 2026-12-07 and is
// "My preferences" in the account menu, at /preferences. This address keeps
// forwarding so bookmarks, older help wording and test notifications sent
// before the move still land on it.
export const Route = createFileRoute("/_authenticated/settings/preferences")({
  staticData: { clientRedirect: true },
  component: () => <RedirectFallback to="/preferences" label="My preferences" />,
});
