// The logo on Settings → Branding: a preview, an upload where the database can
// take one, and the web-address box otherwise.
import { useState, type ChangeEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { getLogoUpload } from "@/lib/branding.functions";
import {
  ORG_LOGO_ACCEPT,
  ORG_LOGO_BUCKET,
  logoFileProblem,
  orgLogoPath,
  reencodeLogo,
} from "@/lib/org-logo";
import { logoUrlProblem, normalizeLogoUrl } from "@/lib/branding-form";
import { writeRefused } from "@/lib/error-tag";
import { readableError } from "@/lib/readable-error";
import i18n from "@/lib/i18n";

export function LogoField({
  value,
  onChange,
  onBusy,
  addressProblem,
}: {
  value: string;
  onChange: (url: string) => void;
  /** True while a file is on its way, so Save cannot go out without it. */
  onBusy: (busy: boolean) => void;
  /** What is wrong with the web address, once a Save has been stopped by it. */
  addressProblem: string | null;
}) {
  const uploadFn = useServerFn(getLogoUpload);
  // A failed check reads as "no upload": the address box always works.
  const q = useQuery({ queryKey: ["logo-upload"], queryFn: () => uploadFn() });
  const canUpload = q.data?.available === true;
  const [uploading, setUploading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [showAddress, setShowAddress] = useState(false);
  const [broken, setBroken] = useState<string | null>(null);
  // What Save would store, so a bare domain previews as it will be saved.
  const url = normalizeLogoUrl(value);
  const invalid = !!logoUrlProblem(value);

  async function pick(e: ChangeEvent<HTMLInputElement>) {
    const input = e.target;
    const file = input.files?.[0];
    // So choosing the same file again after a failure still fires.
    input.value = "";
    if (!file || !q.data) return;
    const bad = logoFileProblem(file);
    setProblem(bad);
    if (bad) return;
    setUploading(true);
    onBusy(true);
    try {
      const png = await reencodeLogo(file);
      const path = orgLogoPath(q.data.orgId, crypto.randomUUID());
      const { error } = await supabase.storage
        .from(ORG_LOGO_BUCKET)
        .upload(path, png, { contentType: "image/png", upsert: false });
      if (error) throw writeRefused(error, "uploadLogo");
      onChange(supabase.storage.from(ORG_LOGO_BUCKET).getPublicUrl(path).data.publicUrl);
      toast.success("Logo uploaded. Press Save branding to use it.");
    } catch (err) {
      setProblem(readableError(err, i18n.t("common.notSaved")));
    } finally {
      setUploading(false);
      onBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-xs font-medium">Logo</p>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-20 w-40 shrink-0 items-center justify-center rounded-md border bg-white p-2">
          {url && !invalid && broken !== url ? (
            <img
              src={url}
              alt="Your logo"
              className="max-h-full max-w-full object-contain"
              onError={() => setBroken(url)}
            />
          ) : (
            <span className="text-center text-xs text-neutral-500">
              {url ? "This image did not load" : "No logo yet"}
            </span>
          )}
        </div>
        {url ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange("")}>
            Remove logo
          </Button>
        ) : null}
      </div>
      {canUpload ? (
        <div className="space-y-1">
          <Label htmlFor="branding-logo-file" className="text-xs">
            Upload a logo (PNG, JPG or WebP)
          </Label>
          <Input
            id="branding-logo-file"
            type="file"
            accept={ORG_LOGO_ACCEPT}
            disabled={uploading}
            onChange={pick}
          />
          {uploading ? (
            <p role="status" className="text-xs text-muted-foreground">
              Uploading…
            </p>
          ) : null}
          {problem ? (
            <p role="alert" className="text-xs text-destructive">
              {problem}
            </p>
          ) : null}
          {!showAddress ? (
            <Button type="button" variant="link" size="sm" onClick={() => setShowAddress(true)}>
              Use a web address instead
            </Button>
          ) : null}
        </div>
      ) : null}
      {!canUpload || showAddress || invalid ? (
        <div>
          <Label htmlFor="branding-logo-url" className="text-xs">
            Logo web address
          </Label>
          <Input
            id="branding-logo-url"
            type="url"
            className="mt-1"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            // Stays open while it is being corrected.
            onFocus={() => setShowAddress(true)}
            onBlur={() => onChange(normalizeLogoUrl(value))}
            placeholder="https://…/logo.png"
            aria-invalid={!!addressProblem}
            aria-describedby={addressProblem ? "branding-logo-url-problem" : undefined}
          />
          {addressProblem ? (
            <p id="branding-logo-url-problem" className="mt-1 text-xs text-destructive">
              {addressProblem}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
