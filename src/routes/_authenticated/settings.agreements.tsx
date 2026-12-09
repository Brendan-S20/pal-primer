// The business's own terms and waivers, which clients sign in their portal.
// HoundStack supplies no wording.
import { createFileRoute } from "@tanstack/react-router";
import { AgreementsSettings } from "@/components/settings/AgreementsSettings";
import { titleHead } from "@/lib/page-title";

export const Route = createFileRoute("/_authenticated/settings/agreements")({
  head: () => titleHead("Agreements", "Settings"),
  component: AgreementsSettings,
});
