import { AddonGroomFields } from "@/components/settings/AddonGroomFields";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { listAddonServices, upsertAddonService } from "@/lib/addons.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { readableError } from "@/lib/readable-error";
import i18n from "@/lib/i18n";
import { SettingsLoadGate } from "@/components/settings/SettingsLoadGate";
import { addOnExampleFor } from "@/lib/service-lines";
import { useServiceLines } from "@/components/CommercialOnly";

// The business's add-on catalog: extras its team bills on top of a visit.
// It was its own page, Settings → Add-ons, until the Settings regroup
// (2026-12-07) put it on Services, beside the things it is added to.
// /settings/addons forwards to Services.

const FREQS = ["", "weekly", "biweekly", "monthly", "quarterly", "yearly"];
const FREQUENCY_LABELS: Record<string, string> = {
  weekly: "Weekly",
  biweekly: "Every 2 weeks",
  monthly: "Monthly",
  quarterly: "Every 3 months",
  yearly: "Yearly",
};

const ADDON_KIND_LABEL: Record<string, string> = {
  one_time: "One-time",
  recurring: "Recurring",
};

function addonFrequencyLabel(value: string | null | undefined): string {
  return value ? (FREQUENCY_LABELS[value] ?? "Recurring") : "None";
}

const EMPTY_DRAFT = {
  durationMin: "0",
  serviceLine: "",
  code: "",
  name: "",
  // Kept as the raw string while typing — reformatting to cents on every
  // keystroke silently turned "10.00" into $1.00 (P1.1).
  price: "",
  kind: "one_time" as "one_time" | "recurring",
  default_frequency: "" as string,
  description: "",
};

export function AddonsCatalog() {
  const qc = useQueryClient();
  const list = useServerFn(listAddonServices);
  const upsert = useServerFn(upsertAddonService);
  const q = useQuery({
    queryKey: ["addon-services", "all"],
    queryFn: () => list({ data: { includeInactive: true } }),
  });

  const services: any[] = q.data?.services ?? [];
  // The placeholder is an example of an add-on for what this business runs:
  // "Extra visit" for pet waste (A-P2-6, #370); something a walker or
  // a groomer would sell otherwise (LINE_SEEDS).
  const { lines } = useServiceLines();
  const example = addOnExampleFor(lines);
  const grooming = lines.includes("mobile_grooming");
  // A new add-on names a line (#640). Until the owner picks one it is the
  // business's first line, which is what the picker shows selected.
  const firstLine = lines[0] ?? "pet_waste";

  const upsertMut = useMutation({
    mutationFn: (v: any) => upsert({ data: v }),
    onSuccess: () => {
      toast.success("Saved");
      qc.invalidateQueries({ queryKey: ["addon-services"] });
      qc.invalidateQueries({ queryKey: ["addon-services", "all"] });
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  const [draft, setDraft] = useState(EMPTY_DRAFT);

  return (
    <div id="add-ons" className="scroll-mt-20 space-y-6">
      <div>
        <h2 className="text-lg font-semibold">Add-on services</h2>
        <p className="text-sm text-muted-foreground">
          Cross-sells your team can bill from the office or in the field.
        </p>
      </div>

      <section className="rounded-lg border bg-card p-5">
        <h2 className="text-sm font-medium">New add-on</h2>
        <form
          className="mt-3 grid gap-3 sm:grid-cols-6"
          onSubmit={(e) => {
            e.preventDefault();
            if (!draft.code || !draft.name) return;
            const { price, durationMin, serviceLine, ...rest } = draft;
            // The form is cleared once the add-on is saved, never on the
            // click: a failed save kept nothing, and the owner retyped it
            // (the #1344 pattern, here in Settings → Services).
            upsertMut.mutate(
              {
                ...rest,
                ...(grooming
                  ? {
                      durationMin: Number(durationMin || "0"),
                      serviceLine: serviceLine || firstLine,
                    }
                  : {}),
                unit_price_cents: Math.max(0, Math.round(parseFloat(price || "0") * 100) || 0),
                default_frequency: draft.default_frequency || null,
                description: draft.description || null,
              },
              { onSuccess: () => setDraft(EMPTY_DRAFT) },
            );
          }}
        >
          <div className="sm:col-span-2">
            <Label>Code</Label>
            <Input
              value={draft.code}
              onChange={(e) => setDraft({ ...draft, code: e.target.value })}
              placeholder={example.code}
            />
          </div>
          <div className="sm:col-span-3">
            <Label>Name</Label>
            <Input
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              placeholder={example.name}
            />
          </div>
          <div className="sm:col-span-1">
            <Label>Price ($)</Label>
            <Input
              type="number"
              step="0.01"
              min="0"
              placeholder="0.00"
              value={draft.price}
              onChange={(e) => setDraft({ ...draft, price: e.target.value })}
            />
          </div>
          <div className="sm:col-span-2">
            <Label>Type</Label>
            <select
              className="h-10 w-full rounded-md border bg-background px-3 text-sm"
              value={draft.kind}
              onChange={(e) => setDraft({ ...draft, kind: e.target.value as any })}
            >
              <option value="one_time">One-time</option>
              <option value="recurring">Recurring</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <Label>Default frequency</Label>
            <select
              className="h-10 w-full rounded-md border bg-background px-3 text-sm"
              value={draft.default_frequency}
              onChange={(e) => setDraft({ ...draft, default_frequency: e.target.value })}
            >
              {FREQS.map((f) => (
                <option key={f} value={f}>
                  {addonFrequencyLabel(f)}
                </option>
              ))}
            </select>
          </div>
          <AddonGroomFields
            grooming={grooming}
            durationMin={draft.durationMin}
            serviceLine={draft.serviceLine || firstLine}
            onChange={(patch) => setDraft({ ...draft, ...patch })}
          />
          <div className="sm:col-span-2 flex items-end">
            <Button type="submit" disabled={upsertMut.isPending}>
              Add add-on
            </Button>
          </div>
        </form>
      </section>

      <section className="rounded-lg border bg-card p-5">
        <h2 className="text-sm font-medium">Catalog</h2>
        {/* Before #945 "No services yet." was what the catalog said while it
            loaded and after a failed load, which reads as add-ons the
            business sells being gone. */}
        <div className="mt-3">
          <SettingsLoadGate query={q} what="add-on services" fields={2}>
            {services.length === 0 ? (
              <p className="text-sm text-muted-foreground">No add-ons yet.</p>
            ) : (
              <ul className="divide-y">
                {services.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                    <div>
                      <div className="text-sm font-medium">
                        {s.name}
                        {!s.active && (
                          <Badge variant="outline" className="ml-2">
                            Inactive
                          </Badge>
                        )}
                        <Badge variant="secondary" className="ml-2 text-3xs">
                          {ADDON_KIND_LABEL[s.kind] ?? s.kind}
                        </Badge>
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {s.kind === "recurring" && s.default_frequency
                          ? ` · ${addonFrequencyLabel(s.default_frequency)}`
                          : ""}
                      </div>
                      {s.description && (
                        <div className="text-xs text-muted-foreground">{s.description}</div>
                      )}
                    </div>
                    {grooming && (
                      <CatalogGroomFields
                        key={`${s.id}-${s.duration_min}-${s.service_line}`}
                        service={s}
                        saving={upsertMut.isPending}
                        onSave={(patch) => upsertMut.mutate({ ...s, ...patch })}
                      />
                    )}
                    <div className="flex flex-wrap items-center gap-3">
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        className="h-8 w-24"
                        defaultValue={(s.unit_price_cents / 100).toFixed(2)}
                        onBlur={(e) => {
                          const cents = Math.round(parseFloat(e.target.value || "0") * 100);
                          if (cents !== s.unit_price_cents) {
                            upsertMut.mutate({ ...s, unit_price_cents: cents });
                          }
                        }}
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => upsertMut.mutate({ ...s, active: !s.active })}
                      >
                        {s.active ? "Deactivate" : "Activate"}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </SettingsLoadGate>
        </div>
      </section>
    </div>
  );
}

function CatalogGroomFields({
  service,
  saving,
  onSave,
}: {
  service: any;
  saving: boolean;
  onSave: (patch: { durationMin: number; serviceLine: string }) => void;
}) {
  const [fields, setFields] = useState({
    durationMin: String(service.duration_min ?? 0),
    serviceLine: service.service_line ?? "pet_waste",
  });
  return (
    <form
      className="grid w-full min-w-0 gap-3 sm:grid-cols-6"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({
          durationMin: Number(fields.durationMin || "0"),
          serviceLine: fields.serviceLine || "pet_waste",
        });
      }}
    >
      <AddonGroomFields
        grooming
        durationMin={fields.durationMin}
        serviceLine={fields.serviceLine}
        onChange={(patch) => setFields({ ...fields, ...patch })}
      />
      <Button
        type="submit"
        className="min-h-11 self-end sm:col-span-6 xl:col-span-2"
        disabled={saving}
      >
        Save appointment details
      </Button>
    </form>
  );
}
