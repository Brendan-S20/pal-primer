// Business name, logo, brand color and office contact, in one place. They were
// half of the Client portal page, though the signup form, emails and directory
// listing read them too.
import { createFileRoute } from "@tanstack/react-router";
import { BrandingCard } from "@/components/settings/BrandingCard";
import { titleHead } from "@/lib/page-title";
import { prefetchBrandingPage } from "@/lib/settings-prefetch";

export const Route = createFileRoute("/_authenticated/settings/branding")({
  head: () => titleHead("Branding", "Settings"),
  loader: ({ context }) => {
    prefetchBrandingPage(context.queryClient);
  },
  component: BrandingSettings,
});

function BrandingSettings() {
  return (
    <div className="space-y-6">
      <BrandingCard />
    </div>
  );
}
