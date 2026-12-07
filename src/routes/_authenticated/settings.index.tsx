import { createFileRoute } from "@tanstack/react-router";
import { RedirectFallback } from "@/components/RedirectFallback";
import { useMyRole } from "@/hooks/useMyRole";

// /settings opens the first business section. A technician has none (their
// one page, My preferences, is in the account menu since 2026-12-07), so a
// bookmark of /settings takes them there instead of to a page they may not
// open.
export const Route = createFileRoute("/_authenticated/settings/")({
  staticData: { clientRedirect: true },
  component: SettingsIndex,
});

function SettingsIndex() {
  const { role } = useMyRole();
  // The role arrives with the shell; until then say where this is going.
  if (!role) return <p className="text-sm text-muted-foreground">Opening Settings…</p>;
  return role === "tech" ? (
    <RedirectFallback to="/preferences" label="My preferences" />
  ) : (
    <RedirectFallback to="/settings/business" label="Business defaults" />
  );
}
