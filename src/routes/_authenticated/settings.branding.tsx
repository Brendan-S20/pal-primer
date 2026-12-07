// PROTOTYPE (proto/settings-map, do not merge). A mock of the proposed
// Settings → Branding page: the business's name, logo, brand color, office
// phone, office email, address and website in one place, read by the client
// portal, the signup form, invoices and emails. The directory listing would
// offer the logo but keeps its own public name, phone and email.
//
// It reads the saved values so the screenshot shows real data, and it saves
// nothing. The logo "upload" is a static mock: a real one needs a storage
// bucket, which is a migration and needs Brendan's approval.
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getOrgBranding } from "@/lib/org.functions";
import { titleHead } from "@/lib/page-title";

export const Route = createFileRoute("/_authenticated/settings/branding")({
  head: () => titleHead("Branding", "Settings"),
  component: BrandingPrototype,
});

function BrandingPrototype() {
  const getFn = useServerFn(getOrgBranding);
  const q = useQuery({ queryKey: ["org-branding"], queryFn: () => getFn() });

  const [name, setName] = useState("");
  const [color, setColor] = useState("#16a34a");
  const [logoUrl, setLogoUrl] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState("");
  const [website, setWebsite] = useState("");

  useEffect(() => {
    if (!q.data) return;
    setName(q.data.name ?? "");
    setColor(q.data.brand_color ?? "#16a34a");
    setLogoUrl(q.data.logo_url ?? "");
    setPhone(q.data.contact_phone ?? "");
    setEmail(q.data.contact_email ?? "");
    setAddress(q.data.contact_address ?? "");
  }, [q.data]);

  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold">Branding</h2>
        <p className="text-sm text-muted-foreground">
          How your business appears to clients. Your client portal, signup form, invoices and
          emails all use what you set here.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Logo and color</CardTitle>
          <CardDescription>
            Your directory listing can show this logo too. Turn that on in Directory listing.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div id="branding-logo" className="flex flex-wrap items-center gap-4">
            <div
              className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border text-lg font-semibold text-white"
              style={{ backgroundColor: logoUrl ? undefined : color }}
              aria-hidden="true"
            >
              {logoUrl ? (
                <img src={logoUrl} alt="" className="h-full w-full object-contain" />
              ) : (
                initials || "?"
              )}
            </div>
            <div className="space-y-1">
              <Label>Logo</Label>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => toast("Prototype: upload is not built yet.")}
                >
                  {logoUrl ? "Replace logo" : "Upload logo"}
                </Button>
                {logoUrl && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => toast("Prototype: nothing is removed.")}
                  >
                    Remove
                  </Button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                PNG, JPG or SVG, square works best. Without one, clients see your initials.
              </p>
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="branding-color">Brand color</Label>
            <div className="flex items-center gap-2">
              <input
                id="branding-color"
                type="color"
                value={color}
                onChange={(e) => setColor(e.target.value)}
                className="h-10 w-14 cursor-pointer rounded-md border bg-background p-1"
              />
              <span className="text-sm text-muted-foreground">{color}</span>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Business details</CardTitle>
          <CardDescription>
            Shown on invoices, emails and your client portal.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <Field id="branding-name" label="Business name" value={name} onChange={setName} />
          <Field id="branding-phone" label="Office phone" value={phone} onChange={setPhone} type="tel" />
          <Field id="branding-email" label="Office email" value={email} onChange={setEmail} type="email" />
          <Field
            id="branding-website"
            label="Website"
            value={website}
            onChange={setWebsite}
            type="url"
            placeholder="https://"
          />
          <div className="md:col-span-2">
            <Field id="branding-address" label="Address" value={address} onChange={setAddress} />
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button type="button" onClick={() => toast("Prototype: nothing was saved.")}>
          Save branding
        </Button>
      </div>
    </div>
  );
}

function Field(props: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  placeholder?: string;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={props.id}>{props.label}</Label>
      <Input
        id={props.id}
        type={props.type ?? "text"}
        value={props.value}
        placeholder={props.placeholder}
        onChange={(e) => props.onChange(e.target.value)}
      />
    </div>
  );
}
