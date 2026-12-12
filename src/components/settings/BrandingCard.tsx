// Settings → Branding: the one place a business's name, logo, brand color,
// office phone and office email are set. The client portal, signup form,
// emails, invoices and directory read these same organizations columns.
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { LogoField } from "@/components/settings/LogoField";
import { SettingsLoadGate } from "@/components/settings/SettingsLoadGate";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useMyProfile } from "@/hooks/useMyProfile";
import { useMyRole } from "@/hooks/useMyRole";
import {
  colorProblem,
  emailProblem,
  logoUrlProblem,
  normalizeColor,
  normalizeLogoUrl,
  revealField,
} from "@/lib/branding-form";
import { isValidOrgName } from "@/lib/dna-linkage";
import { getOrgBranding, updateOrgBranding } from "@/lib/org.functions";
import { readableError } from "@/lib/readable-error";
import i18n from "@/lib/i18n";

export function BrandingCard() {
  const qc = useQueryClient();
  const getFn = useServerFn(getOrgBranding);
  const setFn = useServerFn(updateOrgBranding);
  const q = useQuery({ queryKey: ["org-branding"], queryFn: () => getFn() });
  const { role } = useMyRole();
  const canEdit = role === "owner" || role === "office_manager";
  const { authEmail } = useMyProfile();

  const [orgName, setOrgName] = useState("");
  const [brandColor, setBrandColor] = useState("");
  const [logoUrl, setLogoUrl] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [uploading, setUploading] = useState(false);
  // The fields start blank and Save sends all of them, so the form is not
  // drawn until the saved row is copied in (#945).
  const [seeded, setSeeded] = useState(false);

  useEffect(() => {
    if (!q.data) return;
    setSeeded(true);
    setOrgName(q.data.name ?? "");
    setBrandColor(q.data.brand_color ?? "");
    setLogoUrl(q.data.logo_url ?? "");
    setContactPhone(q.data.contact_phone ?? "");
    setContactEmail(q.data.contact_email ?? "");
  }, [q.data]);

  const mut = useMutation({
    mutationFn: () =>
      setFn({
        data: {
          name: orgName.trim(),
          // A color nobody chose is not saved: blank stays blank.
          brandColor: normalizeColor(brandColor) || null,
          logoUrl: normalizeLogoUrl(logoUrl) || null,
          contactPhone: contactPhone.trim() || null,
          contactEmail: contactEmail.trim() || null,
        },
      }),
    onSuccess: (res) => {
      toast.success("Branding saved");
      // The office phone saved; only its copy to the owner's Profile did not (#787).
      if (res?.profilePhoneWarning) toast.warning(res.profilePhoneWarning);
      // Every screen that shows one of these. A first office phone may also
      // have filled the owner's Profile phone.
      for (const key of [
        "org-branding",
        "my-org",
        "my-profile",
        "signup-settings",
        "lead-form-config",
        "my-directory-profile",
      ]) {
        qc.invalidateQueries({ queryKey: [key] });
      }
    },
    // A validator failure arrives as a JSON list, which is not for reading.
    onError: (e: Error) =>
      toast.error(
        e.message.trim().startsWith("[")
          ? "Couldn't save. Check the fields and try again."
          : readableError(e, i18n.t("common.notSaved")),
      ),
  });

  const logoProblem = logoUrlProblem(logoUrl);
  const badColor = colorProblem(brandColor);
  const badEmail = emailProblem(contactEmail);
  const [showProblems, setShowProblems] = useState(false);
  const pickerColor = /^#[0-9a-f]{6}$/i.test(normalizeColor(brandColor))
    ? normalizeColor(brandColor)
    : "#16a34a";

  const onSave = () => {
    const first = logoProblem
      ? "branding-logo-url"
      : badColor
        ? "branding-color-code"
        : badEmail
          ? "branding-email"
          : null;
    if (first) {
      setShowProblems(true);
      revealField(document, first);
      return;
    }
    // Show what is about to be saved.
    setLogoUrl(normalizeLogoUrl(logoUrl));
    setBrandColor(normalizeColor(brandColor));
    mut.mutate();
  };

  if (!canEdit) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Branding</CardTitle>
        <CardDescription>
          Your business name, logo, color and office contact. Your client portal, signup form,
          invoices, emails and directory listing use them.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <SettingsLoadGate
          query={{ ...q, data: seeded ? q.data : undefined, isError: q.isError && !seeded }}
          what="branding"
          fields={4}
        >
          <div className="space-y-4">
            <div>
              <Label htmlFor="branding-name" className="text-xs">
                Business name
              </Label>
              <Input
                id="branding-name"
                maxLength={120}
                className="mt-1"
                value={orgName}
                onChange={(e) => setOrgName(e.target.value)}
                placeholder="Riverside Pet Care"
              />
              {orgName.trim().length > 0 && !isValidOrgName(orgName) && (
                <p className="pt-1 text-xs text-destructive">
                  Enter your real business name (not blank or a placeholder like "Test").
                </p>
              )}
            </div>
            <LogoField
              value={logoUrl}
              onChange={setLogoUrl}
              onBusy={setUploading}
              addressProblem={showProblems ? logoProblem : null}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <Label htmlFor="branding-color" className="text-xs">
                  Brand color
                </Label>
                <div className="mt-1 flex gap-2">
                  <Input
                    id="branding-color"
                    type="color"
                    value={pickerColor}
                    onChange={(e) => setBrandColor(e.target.value)}
                    className="h-10 w-14 shrink-0 p-1"
                  />
                  <Input
                    id="branding-color-code"
                    aria-label="Brand color, as a hex code"
                    aria-invalid={showProblems && !!badColor}
                    aria-describedby={
                      showProblems && badColor ? "branding-color-problem" : undefined
                    }
                    value={brandColor}
                    onChange={(e) => setBrandColor(e.target.value)}
                    onBlur={() => setBrandColor(normalizeColor(brandColor))}
                    placeholder="#16a34a"
                    className="min-w-0 sm:max-w-40"
                  />
                </div>
                {showProblems && badColor ? (
                  <p id="branding-color-problem" className="mt-1 text-xs text-destructive">
                    {badColor}
                  </p>
                ) : null}
              </div>
              <div>
                <Label htmlFor="branding-phone" className="text-xs">
                  Office phone
                </Label>
                <Input
                  id="branding-phone"
                  maxLength={30}
                  type="tel"
                  className="mt-1"
                  value={contactPhone}
                  onChange={(e) => setContactPhone(e.target.value)}
                  placeholder="+1 555 123 4567"
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Clients can tap it to call from their portal.
                </p>
              </div>
              <div>
                <Label htmlFor="branding-email" className="text-xs">
                  Office email
                </Label>
                <Input
                  id="branding-email"
                  type="email"
                  className="mt-1"
                  value={contactEmail}
                  onChange={(e) => setContactEmail(e.target.value)}
                  placeholder="hello@your-company.com"
                  aria-invalid={showProblems && !!badEmail}
                  aria-describedby={showProblems && badEmail ? "branding-email-problem" : undefined}
                />
                {showProblems && badEmail ? (
                  <p id="branding-email-problem" className="mt-1 text-xs text-destructive">
                    {badEmail}
                  </p>
                ) : null}
                {/* This is the reply-to on every email customers get (BUILD-5). */}
                {contactEmail.trim() ? (
                  <p className="mt-1 text-xs text-muted-foreground">
                    Replies to invoices and reminders come back to this address.
                  </p>
                ) : (
                  <div className="mt-1 space-y-1">
                    <p className="text-xs text-amber-700 dark:text-amber-400">
                      Add one. Invoices and reminders are sent from a no-reply address, so any
                      client who hits Reply today is writing to nobody.
                    </p>
                    {/* One tap to the address the owner already reads (D14). It
                    fills the field; Save below saves it, like any edit. */}
                    {authEmail && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="max-w-full"
                        data-use-sign-in-email
                        onClick={() => setContactEmail(authEmail)}
                      >
                        <span className="min-w-0 truncate">Use {authEmail}</span>
                      </Button>
                    )}
                  </div>
                )}
              </div>
            </div>
            <div className="flex justify-end">
              {/* Kept on one line: tests/an-oauth-signup-was-named-after-the-
                  person-not-the-business.test.ts reads this spelling. */}
              {/* prettier-ignore */}
              <Button onClick={onSave} disabled={mut.isPending || uploading || !isValidOrgName(orgName)}>
                {mut.isPending ? "Saving…" : "Save branding"}
              </Button>
            </div>
          </div>
        </SettingsLoadGate>
      </CardContent>
    </Card>
  );
}
