// Everything a customer sees, in one place.
//
// The portal address and the portal's branding and policy used to live under
// Preferences, alongside Language, Time zone and Demo data. Eight cards on one
// page, 3,961px of it on a phone, under a heading that described about half of
// them.
//
// These two are the clearest case of the owner's own rule, stated about
// Profile and applying in both directions: a preference belongs under
// Preferences, and a thing that is not one does not. A sign-in address a
// CUSTOMER types belongs with the rest of the customer-facing settings. The
// logo and colors have since moved on to Settings → Branding.
import { createFileRoute } from "@tanstack/react-router";
import { PortalAddressCard, PortalSelfServeCard } from "@/components/settings/ClientPortalCards";
import { PortalBookingCard } from "@/components/settings/PortalBookingCard";
import { PortalChangePolicyCard } from "@/components/settings/PortalChangePolicyCard";
import { titleHead } from "@/lib/page-title";
import { prefetchClientPortalPage } from "@/lib/settings-prefetch";

export const Route = createFileRoute("/_authenticated/settings/client-portal")({
  head: () => titleHead("Client portal", "Settings"),
  // #786: the three cards' reads start with the navigation (or the hover
  // before it), not after this page's chunk has loaded and mounted. Nothing
  // is awaited. See lib/settings-prefetch.ts.
  loader: ({ context }) => {
    prefetchClientPortalPage(context.queryClient);
  },
  component: ClientPortalSettings,
});

function ClientPortalSettings() {
  return (
    <div className="space-y-6">
      <PortalAddressCard />
      <PortalSelfServeCard />
      <PortalChangePolicyCard />
      <PortalBookingCard />
    </div>
  );
}
