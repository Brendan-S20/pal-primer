import { createFileRoute } from "@tanstack/react-router";
import { RedirectFallback } from "@/components/RedirectFallback";

// Settings → Add-ons is now part of Settings → Services (2026-12-07): an
// add-on is something sold on top of a service, so the catalog sits on the
// same page, under the services. The address keeps forwarding so bookmarks,
// older help wording and anybody's muscle memory still land on it.
export const Route = createFileRoute("/_authenticated/settings/addons")({
  staticData: { clientRedirect: true },
  component: () => <RedirectFallback to="/settings/services" label="Services" />,
});
