// The portal's sign-in address, and what clients can do there. The name, logo,
// color and office contact are on Settings → Branding (BrandingCard.tsx).
//
// ── WHY THEY ARE NOT IN PREFERENCES ANY MORE ─────────────────────────────
//
// They were, along with Language, Time zone, Field tech app, Menus and top
// bar, Commercial accounts and Demo data -- eight cards on one page, 3,961px
// tall on a phone, under a heading that describes about half of them.
//
// The owner's own rule, given about Profile: a control that is a preference
// belongs under Preferences. The inverse is the same rule, and these two are
// the clearest case of it. A portal sign-in address and a change policy are
// not preferences; they are what a CUSTOMER meets, which is what the
// Client-facing group in the settings nav is for.
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SettingsLoadGate } from "@/components/settings/SettingsLoadGate";
import { useServerFn } from "@tanstack/react-start";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { readableError } from "@/lib/readable-error";
import i18n from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { AddressAutocomplete } from "@/components/AddressAutocomplete";
import { useMyRole } from "@/hooks/useMyRole";
import { portalSlugFromName } from "@/lib/setup-prefill";
import { linkOrigin } from "@/lib/app-origin";
import {
  getOrgBranding,
  updateOrgBranding,
  getMyOrg,
  setPortalSlug,
  suggestPortalSlug,
} from "@/lib/org.functions";

export function PortalAddressCard() {
  const qc = useQueryClient();
  const orgFn = useServerFn(getMyOrg);
  const setFn = useServerFn(setPortalSlug);
  const suggestFn = useServerFn(suggestPortalSlug);
  const { role } = useMyRole();
  const canEdit = role === "owner" || role === "office_manager";

  const q = useQuery({ queryKey: ["my-org"], queryFn: () => orgFn(), staleTime: 60_000 });
  const currentSlug = (q.data?.organization as any)?.portal_slug as string | undefined;
  const orgName = (q.data?.organization as { name?: string | null } | undefined)?.name ?? undefined;
  // null until touched, so the box shows the stored address from the first
  // frame the answer is here, rather than blank until an effect copies it
  // (#945).
  const [slugEdit, setSlug] = useState<string | null>(null);
  // A business with no address yet (one set up before setup step 1 asked for
  // it, D14) is shown the one its name gives, ready to save, rather than an
  // empty box after `/portal/`. Shown, not saved: Save address saves it.
  const slug = slugEdit ?? (currentSlug || (orgName ? portalSlugFromName(orgName) : ""));
  const suggested = !currentSlug && !!orgName && slug === portalSlugFromName(orgName);

  const mut = useMutation({
    mutationFn: () => setFn({ data: { slug } }),
    onSuccess: (r) => {
      setSlug(r.slug);
      toast.success("Portal address saved");
      qc.invalidateQueries({ queryKey: ["my-org"] });
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });
  const suggestMut = useMutation({
    mutationFn: () => suggestFn(),
    onSuccess: (r) => setSlug(r.slug),
  });

  if (!canEdit) return null;
  // THE ONE THE OWNER SAW. This card shows the company's permanent portal
  // address, to be put on a website and read to customers — and it rendered
  // `capacitor://localhost/portal/` in the iOS app.
  //
  // The ternary is backwards for the native build in exactly the way
  // onboarding.tsx was: it prefers the page origin whenever a browser exists,
  // and inside the binary a browser DOES exist with an origin no customer can
  // open. The fallback was already the right answer for every platform.
  const base = linkOrigin();

  return (
    <Card>
      <CardHeader>
        <CardTitle>Portal sign-in address</CardTitle>
        <CardDescription>
          Your company's permanent portal link. Put it on your website so clients can sign in
          anytime. They'll enter their phone or email and get a one-time code.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <SettingsLoadGate query={q} what="portal address" fields={1}>
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-1 text-sm">
              <span className="text-muted-foreground">
                {base.replace(/^https?:\/\//, "")}/portal/
              </span>
              <Input
                aria-label="Portal address"
                value={slug}
                onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
                className="h-8 w-48"
                placeholder="your-company"
              />
            </div>
            <div className="flex gap-2">
              <Button
                size="sm"
                disabled={mut.isPending || !slug || slug === currentSlug}
                onClick={() => mut.mutate()}
              >
                {mut.isPending ? "Saving…" : "Save address"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={suggestMut.isPending}
                onClick={() => suggestMut.mutate()}
              >
                Suggest from name
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {suggested
                ? "Suggested from your business name. Save it to turn the address on. "
                : ""}
              Letters, numbers, and hyphens only. Existing client links keep working automatically.
            </p>
          </div>
        </SettingsLoadGate>
      </CardContent>
    </Card>
  );
}

export function PortalSelfServeCard() {
  const qc = useQueryClient();
  const getFn = useServerFn(getOrgBranding);
  const setFn = useServerFn(updateOrgBranding);
  const q = useQuery({ queryKey: ["org-branding"], queryFn: () => getFn() });
  const { role } = useMyRole();
  const canEdit = role === "owner" || role === "office_manager";

  const [contactAddress, setContactAddress] = useState("");
  const [cutoff, setCutoff] = useState(18);
  const [allowResched, setAllowResched] = useState(true);
  const [allowHold, setAllowHold] = useState(true);
  const [allowFreq, setAllowFreq] = useState(true);
  const [autoApply, setAutoApply] = useState(false);
  // Every field above starts as a default (blank, 18 hours, all switches on),
  // and Save sends all of them. So the form is not drawn until the effect
  // below has copied the saved row in (#945).
  const [seeded, setSeeded] = useState(false);

  useEffect(() => {
    if (!q.data) return;
    setSeeded(true);
    setContactAddress(q.data.contact_address ?? "");
    setCutoff(q.data.portal_reschedule_cutoff_hours ?? 18);
    setAllowResched(q.data.portal_allow_self_reschedule);
    setAllowHold(q.data.portal_allow_vacation_hold);
    setAllowFreq(q.data.portal_allow_frequency_change);
    setAutoApply(q.data.portal_auto_apply_changes);
  }, [q.data]);

  const mut = useMutation({
    mutationFn: () =>
      setFn({
        data: {
          contactAddress: contactAddress.trim() || null,
          portalRescheduleCutoffHours: cutoff,
          portalAllowSelfReschedule: allowResched,
          portalAllowVacationHold: allowHold,
          portalAllowFrequencyChange: allowFreq,
          portalAutoApplyChanges: autoApply,
        },
      }),
    onSuccess: () => {
      toast.success("Portal settings saved");
      qc.invalidateQueries({ queryKey: ["org-branding"] });
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  if (!canEdit) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Client portal policy</CardTitle>
        <CardDescription>
          Your business address, and what clients can change themselves.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <SettingsLoadGate
          query={{ ...q, data: seeded ? q.data : undefined, isError: q.isError && !seeded }}
          what="portal settings"
          fields={4}
        >
          <div className="space-y-4">
            <p className="text-sm">
              Logo and colors:{" "}
              <Link to="/settings/branding" className="underline">
                Branding
              </Link>
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="portal-address" className="text-xs">
                  Business address
                </Label>
                {/* Autocomplete over ONE free-text line, which is a deliberate
                pair of decisions.
                  Autocomplete, because the claim in the note below that
                nothing geocodes this stopped being true: org.functions.ts
                geocodes it on save, and staff_start_point falls back to the
                business location when a technician has no start address of
                their own (migration 20260815180000). A matched address is a
                pin the planner can trust; a hand-typed one is whatever
                Nominatim makes of it.
                  Still one line, because a PO box is a legitimate value here
                and the provider only matches street_address/premise — that
                tenant types their box number and saves it exactly as today.
                Splitting into street/city/state would lock them out for a
                field that is mostly printed in an email footer. */}
                <AddressAutocomplete
                  id="portal-address"
                  className="mt-1"
                  value={contactAddress}
                  onChangeText={setContactAddress}
                  onResolved={(r) => setContactAddress(r.address.formatted.slice(0, 300))}
                  placeholder="Street, city, state and ZIP"
                  maxLength={300}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  {contactAddress.trim()
                    ? "Shown in the footer of emails to your clients."
                    : "Optional, but it goes in the footer of your client emails, and a service company with an address on it reads as a real local business."}
                </p>
              </div>
              <div>
                <Label htmlFor="portal-cutoff" className="text-xs">
                  Change cutoff (hours before visit)
                </Label>
                <Input
                  id="portal-cutoff"
                  className="mt-1"
                  type="number"
                  min={0}
                  max={168}
                  value={cutoff}
                  onChange={(e) => setCutoff(Math.max(0, Number(e.target.value) || 0))}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Below this window clients can no longer self-serve reschedule or skip.
                </p>
              </div>
            </div>

            <div className="border-t pt-4 space-y-3">
              <p className="text-sm font-medium">Self-serve permissions</p>
              <div className="flex items-center justify-between">
                <div className="text-sm">Allow clients to reschedule visits</div>
                <Switch
                  checked={allowResched}
                  onCheckedChange={setAllowResched}
                  aria-label="Allow clients to reschedule visits"
                />
              </div>
              <div className="flex items-center justify-between">
                <div className="text-sm">Allow clients to request vacation holds</div>
                <Switch
                  checked={allowHold}
                  onCheckedChange={setAllowHold}
                  aria-label="Allow clients to request vacation holds"
                />
              </div>
              <div className="flex items-center justify-between">
                <div className="text-sm">Allow clients to change plan frequency</div>
                <Switch
                  checked={allowFreq}
                  onCheckedChange={setAllowFreq}
                  aria-label="Allow clients to change plan frequency"
                />
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-sm">Auto-apply requested changes</div>
                  <div className="text-xs text-muted-foreground">
                    Off (default): the office reviews every change. On: changes take effect
                    immediately.
                  </div>
                </div>
                <Switch
                  checked={autoApply}
                  onCheckedChange={setAutoApply}
                  aria-label="Auto-apply requested changes"
                />
              </div>
            </div>

            <div className="flex justify-end">
              <Button onClick={() => mut.mutate()} disabled={mut.isPending}>
                {mut.isPending ? "Saving…" : "Save portal settings"}
              </Button>
            </div>
          </div>
        </SettingsLoadGate>
      </CardContent>
    </Card>
  );
}
