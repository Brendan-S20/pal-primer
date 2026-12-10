import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { readableError } from "@/lib/readable-error";
import i18n from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { SettingsLoadGate } from "@/components/settings/SettingsLoadGate";
import { listAgreements, saveAgreement } from "@/lib/agreements.functions";
import { AGREEMENT_BODY_MAX, AGREEMENT_TITLE_MAX, type Agreement } from "@/lib/agreements";

export function AgreementsSettings() {
  const listFn = useServerFn(listAgreements);
  const q = useQuery({
    queryKey: ["agreements"],
    queryFn: async () => {
      const r = await listFn();
      // An empty answer is a failed load, not "no agreements": the page must
      // not draw an editable form, or its notice, from nothing.
      if (!r || typeof r.available !== "boolean" || !Array.isArray(r.agreements)) {
        throw new Error("Agreements could not be loaded.");
      }
      return r;
    },
  });
  const [adding, setAdding] = useState(false);
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Agreements</CardTitle>
          <CardDescription>
            Your terms and waivers, signed by clients in their portal. Your business is responsible
            for its own terms.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <SettingsLoadGate query={q} what="agreements">
            {(data) =>
              !data.available ? (
                <p className="text-sm text-muted-foreground">
                  Agreements are not switched on for this account yet.
                </p>
              ) : (
                <>
                  {data.agreements.map((a) => (
                    // Keyed on the version, so a saved change reloads the form.
                    <AgreementForm key={`${a.id}:${a.version}`} agreement={a} />
                  ))}
                  {adding ? (
                    <AgreementForm onDone={() => setAdding(false)} />
                  ) : (
                    <Button variant="outline" onClick={() => setAdding(true)}>
                      Add an agreement
                    </Button>
                  )}
                </>
              )
            }
          </SettingsLoadGate>
        </CardContent>
      </Card>
    </div>
  );
}

function AgreementForm({ agreement, onDone }: { agreement?: Agreement; onDone?: () => void }) {
  const qc = useQueryClient();
  const saveFn = useServerFn(saveAgreement);
  const [title, setTitle] = useState(agreement?.title ?? "");
  const [body, setBody] = useState(agreement?.body ?? "");
  const [required, setRequired] = useState(agreement?.required ?? false);
  const [active, setActive] = useState(agreement?.active ?? true);
  const key = agreement?.id ?? "new";
  const save = useMutation({
    mutationFn: () =>
      saveFn({ data: { id: agreement?.id, title: title.trim(), body, required, active } }),
    onSuccess: async () => {
      toast.success("Agreement saved");
      await qc.invalidateQueries({ queryKey: ["agreements"] });
      qc.invalidateQueries({ queryKey: ["unsigned-agreements"] });
      qc.invalidateQueries({ queryKey: ["client-agreements"] });
      onDone?.();
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });
  const canSave = !!title.trim() && !!body.trim() && !save.isPending;
  const wordsChanged = !!agreement && (title.trim() !== agreement.title || body !== agreement.body);
  return (
    // Not a <form>: Radix draws a hidden checkbox beside every Switch inside
    // one, 20px tall and off the column's left edge, which the margin and
    // tap-size sweeps rightly count. Enter in the title saves, as a form would.
    <div className="space-y-3 rounded-md border p-4">
      <div className="space-y-1.5">
        <Label htmlFor={`agreement-title-${key}`}>Title</Label>
        <Input
          id={`agreement-title-${key}`}
          maxLength={AGREEMENT_TITLE_MAX}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && canSave) {
              e.preventDefault();
              save.mutate();
            }
          }}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`agreement-body-${key}`}>Text</Label>
        <Textarea
          id={`agreement-body-${key}`}
          rows={10}
          maxLength={AGREEMENT_BODY_MAX}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </div>
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={`agreement-active-${key}`}>Ask clients to sign</Label>
        <Switch id={`agreement-active-${key}`} checked={active} onCheckedChange={setActive} />
      </div>
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={`agreement-required-${key}`}>Required before first visit</Label>
        <Switch id={`agreement-required-${key}`} checked={required} onCheckedChange={setRequired} />
      </div>
      <p className="text-xs text-muted-foreground">
        Required shows a notice on the client and visit screens until it is signed. It does not stop
        you scheduling.
      </p>
      {wordsChanged && (
        <p className="text-sm text-muted-foreground">
          Saving makes version {agreement.version + 1}. Clients are asked to sign it again. Signed
          copies keep the words they signed.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => save.mutate()} disabled={!canSave}>
          {save.isPending ? "Saving…" : "Save"}
        </Button>
        {onDone && (
          <Button type="button" variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        )}
      </div>
    </div>
  );
}
