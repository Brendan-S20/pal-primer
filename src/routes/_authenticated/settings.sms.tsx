import { createFileRoute, Link } from "@tanstack/react-router";
import { saasPurchaseAllowed } from "@/lib/app-store-billing";
import { platform } from "@/lib/native";
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AlertTriangle, CheckCircle2, Clock, Info } from "lucide-react";
import { toast } from "sonner";
import { readableError } from "@/lib/readable-error";
import i18n from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  checkTextingStatusNow,
  getTextingRegistration,
  saveTextingDraft,
  submitTextingRegistration,
} from "@/lib/texting-registration.functions";
import {
  BUSINESS_TYPES,
  canSubmit,
  describeStatus,
  einSchema,
  registrationDetailsSchema,
  savedEntityRefusesNoEin,
  soleProprietorLegalName,
  type BusinessType,
  type RegistrationStatus,
  UNDER_REVIEW_LINE,
} from "@/lib/texting-registration";
import { getOrgTwilioSettings } from "@/lib/twilio-settings.functions";
import { getTextingHostedSite } from "@/lib/texting-hosted-site.functions";
import {
  HOSTED_POLICIES_LINE,
  HOSTED_SITE_HOST,
  hostedSiteBlocker,
  ownSiteFields,
  siteChoiceFor,
  siteFields,
  type HostedSite,
  type SiteChoice,
} from "@/lib/texting-hosted-site";
import {
  contactsToFile,
  ownerContact,
  splitUsAddress,
  withPrefillDefaults,
  type TextingPrefill,
} from "@/lib/texting-prefill";
import { useMyRole } from "@/hooks/useMyRole";
import { titleHead } from "@/lib/page-title";
import { TextingRejectionAdvice } from "@/components/settings/TextingRejectionAdvice";
import { formatDateTime, formatDay } from "@/lib/format";
import { TextingEinQuestion } from "@/components/settings/TextingEinQuestion";
import { SettingsLoadGate, SettingsOwnerOnly } from "@/components/settings/SettingsLoadGate";
import { TextingFilingReview } from "@/components/settings/TextingFilingReview";
import { textingTermsShort } from "@/lib/sms-segments";
import { SaveStatus } from "@/components/SaveStatus";
import { useUnsavedChangesGuard } from "@/hooks/useUnsavedChangesGuard";

// Settings → Texting (#538, BUILD-3).
//
// One subaccount per business, registered in that business's own name
// (toll-free verification by default). The owner fills in the business's
// details as they appear on its EIN letter and presses Submit; HoundStack
// creates the Twilio subaccount, the business profile, a toll-free number and
// its verification (lib/twilio-provisioning.server). Nobody opens the Twilio
// console. The status below is Twilio's, checked every ten minutes, in plain
// words.
//
// IMP-9 history: this page was once a "Bring your own Twilio" form, then a
// "not yet available" notice while provisioning waited to be built. Nothing
// here asks for a Twilio credential, and the number is never typed in: it is
// issued by Twilio and shown once it is approved.
//
// HoundStack's own toll-free number texts account holders only. It never
// sends to a business's clients, before or after this page is done.

export const Route = createFileRoute("/_authenticated/settings/sms")({
  head: () => titleHead("Texting", "Settings"),
  component: TextingSettings,
});

type Contact = {
  first_name: string;
  last_name: string;
  title: string;
  email: string;
  phone: string;
};
type Form = {
  legal_name: string;
  business_type: BusinessType | "";
  dba: string;
  street: string;
  street2: string;
  city: string;
  region: string;
  postal_code: string;
  website_url: string;
  privacy_url: string;
  terms_url: string;
  business_email: string;
  business_phone: string;
  contacts: [Contact, Contact];
  /** #968: false for a sole proprietor with no EIN. */
  has_ein?: boolean;
  /** #968 review: the type chosen before No, when it was an entity. Sent
   *  with the filing so the server refuses it too. */
  picked_business_type?: BusinessType;
};

const emptyContact = (): Contact => ({
  first_name: "",
  last_name: "",
  title: "",
  email: "",
  phone: "",
});

/** The form as it opens. A saved draft is the owner's own and wins; with
 *  nothing saved, it starts from Business settings and the owner (#970).
 *  The legal name is never prefilled (lib/texting-prefill). */
function formFrom(reg: Record<string, any> | null, s: TextingPrefill): Form {
  const c = Array.isArray(reg?.contacts) ? reg!.contacts : [];
  const contact = (i: number): Contact => ({ ...emptyContact(), ...(c[i] ?? {}) });
  if (!reg) {
    return {
      legal_name: "",
      business_type: "",
      dba: s.businessName,
      ...splitUsAddress(s.address),
      website_url: "",
      privacy_url: "",
      terms_url: "",
      business_email: s.email,
      business_phone: s.phone,
      contacts: [ownerContact(s), emptyContact()],
    };
  }
  return {
    legal_name: reg?.legal_name ?? "",
    business_type: (reg?.business_type as BusinessType) ?? "",
    dba: reg?.dba ?? "",
    street: reg?.street ?? "",
    street2: reg?.street2 ?? "",
    city: reg?.city ?? "",
    region: reg?.region ?? "",
    postal_code: reg?.postal_code ?? "",
    website_url: reg?.website_url ?? "",
    privacy_url: reg?.privacy_url ?? "",
    terms_url: reg?.terms_url ?? "",
    business_email: reg?.business_email ?? "",
    business_phone: reg?.business_phone ?? "",
    contacts: [contact(0), contact(1)],
  };
}

function TextingSettings() {
  const qc = useQueryClient();
  const getFn = useServerFn(getTextingRegistration);
  const q = useQuery({
    queryKey: ["texting-registration"],
    queryFn: () => getFn(),
    // While Twilio has it, keep the screen current without a reload.
    refetchInterval: (query) => {
      const s = (query.state.data as any)?.registration?.status as RegistrationStatus | undefined;
      const live = (query.state.data as any)?.live === true;
      return !live &&
        (s === "submitting" || s === "submitted" || s === "in_review" || s === "approved")
        ? 60_000
        : false;
    },
  });
  const { role } = useMyRole();
  // #969: the business's own mypets page, filed by default.
  const hostedFn = useServerFn(getTextingHostedSite);
  const hostedQ = useQuery({ queryKey: ["texting-hosted-site"], queryFn: () => hostedFn() });

  const reg = q.data?.registration ?? null;
  const status = (reg?.status as RegistrationStatus | undefined) ?? null;
  const live = q.data?.live ?? false;
  const summary = describeStatus(reg as any, (iso) => formatDay(iso), live);
  // site-r2-05: the registration is what the add-on pays for. A business
  // that is already live is never sent back to Billing.
  const needsAddon = !live && q.data?.subscribed === false;

  const checkFn = useServerFn(checkTextingStatusNow);
  const check = useMutation({
    mutationFn: () => checkFn(),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["texting-registration"] }),
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold">Texting</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Your business gets its own toll-free number, registered with carriers in your
          business&apos;s legal name. Reminders, on-my-way notices, invoices and replies to your
          clients go out from it, and only to clients who agreed to texts.
        </p>
      </div>

      {/* #945: this was `isLoading ? … : isError ? … : form`, so a failed
          first load said "Refresh to try again" with nothing to press, and
          because this query polls every minute while carriers review it, one
          failed poll replaced a half-typed registration with that message.
          The gate keeps the form while the saved draft is held. */}
      {role === "tech" ? (
        <SettingsOwnerOnly what="texting setup" />
      ) : (
      <SettingsLoadGate query={q} what="texting setup" fields={4}>
        <>
          <StatusCard
            summary={summary}
            checkedAt={reg?.checked_at ?? null}
            canCheck={status === "submitted" || status === "in_review"}
            checking={check.isPending}
            onCheck={() => check.mutate()}
          />
          {status === "rejected" && (
            <TextingRejectionAdvice code={reg?.rejection_code} reason={reg?.rejection_reason} />
          )}
          {needsAddon && <AddonNeeded />}
          {live && <LiveSender />}
          {canSubmit(status, reg?.updated_at ?? null) ? (
            <RegistrationForm
              // #1122: no registration yet and a saved draft are one form.
              // The first Save turns the one into the other; remounting then
              // threw away "Saved" and the No-EIN answer the owner had just
              // given, neither of which is stored.
              key={status === null || status === "draft" ? "draft" : status}
              initial={formFrom(reg, withPrefillDefaults(q.data?.suggestions))}
              status={status}
              isOwner={role === "owner"}
              needsAddon={needsAddon}
              hosted={hostedQ.data ?? null}
            />
          ) : (
            reg && <FiledDetails reg={reg} />
          )}
          <p className="text-xs text-muted-foreground">
            HoundStack&apos;s own number texts account holders only. It never texts your clients.
          </p>
        </>
      </SettingsLoadGate>
      )}
    </div>
  );
}

function StatusCard({
  summary,
  checkedAt,
  canCheck,
  checking,
  onCheck,
}: {
  summary: ReturnType<typeof describeStatus>;
  checkedAt: string | null;
  canCheck: boolean;
  checking: boolean;
  onCheck: () => void;
}) {
  const Icon =
    summary.tone === "good"
      ? CheckCircle2
      : summary.tone === "bad"
        ? AlertTriangle
        : summary.tone === "waiting"
          ? Clock
          : Info;
  const color =
    summary.tone === "good"
      ? "text-emerald-600"
      : summary.tone === "bad"
        ? "text-destructive"
        : summary.tone === "waiting"
          ? "text-amber-600"
          : "text-muted-foreground";
  return (
    <div className="space-y-3 rounded-lg border bg-card p-4 text-sm" data-testid="texting-status">
      <div className="flex items-start gap-2">
        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${color}`} />
        <div className="min-w-0">
          <div className="font-medium">{summary.title}</div>
          <div className="mt-1 break-words text-xs text-muted-foreground">{summary.detail}</div>
          {checkedAt && canCheck && (
            <div className="mt-1 text-xs text-muted-foreground">
              Last checked {formatDateTime(checkedAt)}. We check again every ten minutes.
            </div>
          )}
        </div>
      </div>
      {canCheck && (
        <Button variant="outline" size="sm" onClick={onCheck} disabled={checking}>
          {checking ? "Checking…" : "Check now"}
        </Button>
      )}
    </div>
  );
}

/** site-r2-05: a business without the add-on can fill in and save its
 *  details, but submitting needs Managed texting on the plan. */
function AddonNeeded() {
  // The iOS and Android apps sell nothing of HoundStack's (app-store-billing):
  // they say the add-on is missing, with no way toward buying it.
  if (!saasPurchaseAllowed(platform())) {
    return (
      <div className="rounded-lg border bg-card p-4 text-sm" data-testid="texting-addon-needed">
        <div className="font-medium">Managed texting is not on this plan</div>
        <div className="mt-1 text-xs text-muted-foreground">
          Submitting your details needs the Managed texting add-on. You can save them now.
        </div>
      </div>
    );
  }
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4 text-sm"
      data-testid="texting-addon-needed"
    >
      <div className="min-w-0">
        <div className="font-medium">Add Managed texting to submit</div>
        <div className="mt-1 text-xs text-muted-foreground">
          Your own registered number is the Managed texting add-on. Add it on Plan &amp; billing,
          then submit your details here. You can save them now.
          {/* A price is a purchase prompt: never in a store build (app-store-billing). */}
          {saasPurchaseAllowed(platform()) && <> It comes with {textingTermsShort()}.</>}
        </div>
      </div>
      <Button asChild size="sm" variant="outline">
        <Link to="/settings/billing">Open Plan &amp; billing</Link>
      </Button>
    </div>
  );
}

/** Once texting is live: the number as the credential row has it, which is
 *  what every text to a client is actually sent from. */
function LiveSender() {
  const fn = useServerFn(getOrgTwilioSettings);
  const q = useQuery({ queryKey: ["org-twilio-settings"], queryFn: () => fn() });
  if (!q.data?.configured) return null;
  return (
    <div className="rounded-lg border bg-card p-4 text-sm">
      <div className="font-medium">Your texting number</div>
      <div className="mt-1 font-mono text-base">
        <span dir="ltr">{q.data.smsFromNumber}</span>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Every text to your clients goes out from this number: messages from your staff, reminders,
        on-my-way notices, review asks and portal sign-in codes. Replies arrive in Messages. Each
        text starts with your business name.
      </p>
    </div>
  );
}

function FiledDetails({ reg }: { reg: Record<string, any> }) {
  const rows: Array<[string, string | null]> = [
    ["Legal name", reg.legal_name],
    ["Doing business as", reg.dba],
    [
      "EIN",
      reg.ein_last4
        ? `ending in ${reg.ein_last4}`
        : reg.business_type === "sole_proprietor"
          ? "None, filed as a sole proprietor"
          : null,
    ],
    ["Website", reg.website_url],
    ["Number", reg.phone_number],
  ];
  return (
    <div className="rounded-lg border bg-card p-4 text-sm">
      <div className="font-medium">What was filed</div>
      <dl className="mt-2 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[auto_1fr]">
        {rows
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="min-w-0 break-words">{v}</dd>
            </div>
          ))}
      </dl>
    </div>
  );
}

/** #968: a filing that went in without an EIN reopens (after a rejection or
 *  a stop) with No still chosen: a sole proprietor filed in contact 1's
 *  name. A draft starts at Yes; nothing stored says otherwise. */
function withEinAnswer(f: Form, status: RegistrationStatus | null): Form {
  const filed = status !== null && status !== "draft";
  const ownName = soleProprietorLegalName(f.contacts[0]);
  const noEin =
    filed &&
    f.business_type === "sole_proprietor" &&
    ownName !== "" &&
    f.legal_name.trim().toLowerCase() === ownName.toLowerCase();
  return { ...f, has_ein: !noEin };
}

/** The form as it opens from `initial`: the EIN answer and the site choice
 *  are worked out from the saved values, not stored. */
function openedForm(
  initial: Form,
  status: RegistrationStatus | null,
): { form: Form; site: SiteChoice } {
  return {
    form: { ...withEinAnswer(initial, status), ...ownSiteFields(initial) },
    site: siteChoiceFor(initial),
  };
}

const DRAFT_TEXT_FIELDS = [
  "legal_name",
  "business_type",
  "dba",
  "street",
  "street2",
  "city",
  "region",
  "postal_code",
  "website_url",
  "privacy_url",
  "terms_url",
  "business_email",
  "business_phone",
] as const;
const CONTACT_FIELDS = ["first_name", "last_name", "title", "email", "phone"] as const;

/** #1122: what Save stores, as the server stores it (trimmed; the EIN answer
 *  and the type picked before No are not stored at all), so two forms that
 *  would save the same row compare equal. */
function storedDraftKey(f: Form): string {
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  return JSON.stringify([
    DRAFT_TEXT_FIELDS.map((k) => text(f[k])),
    [0, 1].map((i) => CONTACT_FIELDS.map((k) => text(f.contacts?.[i]?.[k]))),
  ]);
}

function issuesByField(err: { issues: Array<{ path: PropertyKey[]; message: string }> }) {
  const out: Record<string, string> = {};
  for (const i of err.issues) {
    const key = i.path.map(String).join(".");
    out[key] ??= i.message;
  }
  return out;
}

function RegistrationForm({
  initial,
  status,
  isOwner,
  needsAddon,
  hosted,
}: {
  initial: Form;
  status: RegistrationStatus | null;
  isOwner: boolean;
  needsAddon: boolean;
  hosted: HostedSite | null;
}) {
  const qc = useQueryClient();
  // #969: start on the hosted page unless a website of the owner's own was
  // saved. The typed fields hold only the owner's own website.
  const [site, setSite] = useState<SiteChoice>(() => siteChoiceFor(initial));
  const [form, setForm] = useState<Form>(() => ({
    ...withEinAnswer(initial, status),
    ...ownSiteFields(initial),
  }));
  // #968: the business type picked before "No", kept so it comes back on Yes
  // and so the owner is told an LLC has an EIN rather than silently changed.
  const [beforeNoEin, setBeforeNoEin] = useState<{
    type: BusinessType | "";
    legalName: string;
  } | null>(null);
  const noEin = form.has_ein === false;
  // #968 review: an entity type chosen before No is not advice, it is a
  // block. Submit is off and the server refuses it, until the owner goes
  // back to Yes or says the type was a mistake.
  const entityWithoutEin =
    noEin && !!form.picked_business_type && form.picked_business_type !== "sole_proprietor";
  const pickedByMistake = () => {
    setBeforeNoEin((b) => (b ? { ...b, type: "sole_proprietor" } : b));
    setForm((f) => ({ ...f, picked_business_type: undefined }));
  };
  const answerEin = (has: boolean) => {
    if (has === !noEin) return;
    if (has) {
      // Back to what was typed before No. The owner's own name is not kept
      // as a legal name: with an EIN it is the one on the IRS letter.
      const before = beforeNoEin;
      setBeforeNoEin(null);
      setForm((f) => ({
        ...f,
        has_ein: true,
        business_type: before?.type || f.business_type,
        legal_name: before?.legalName ?? "",
        picked_business_type: undefined,
      }));
      return;
    }
    setBeforeNoEin({ type: form.business_type, legalName: form.legal_name });
    const picked = form.business_type;
    setForm((f) => ({
      ...f,
      has_ein: false,
      business_type: "sole_proprietor",
      legal_name: soleProprietorLegalName(f.contacts[0]),
      picked_business_type: picked && picked !== "sole_proprietor" ? picked : undefined,
    }));
  };
  const filed = siteFields(form, site, hosted);
  const [ein, setEin] = useState("");

  // #1122: "Unsaved changes" while Save would store something new. Compared
  // with the form as it would open from the reloaded draft (the EIN answer,
  // the hosted website and the type picked before No are derived there, not
  // stored), and with the stored row itself, so a good save of any of them
  // reads "Saved". The EIN box is not part of a draft: Save never stores it.
  const opened = openedForm(initial, status);
  const now = storedDraftKey(filed);
  const dirty =
    now !== storedDraftKey(siteFields(opened.form, opened.site, hosted)) &&
    (status === null || now !== storedDraftKey(initial));
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (dirty) setSaved(false);
  }, [dirty]);
  const { dialog: leaveDialog } = useUnsavedChangesGuard(dirty);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const saveFn = useServerFn(saveTextingDraft);
  const submitFn = useServerFn(submitTextingRegistration);

  const save = useMutation({
    mutationFn: () =>
      saveFn({ data: { ...filed, business_type: filed.business_type || undefined } }),
    onSuccess: async () => {
      // "Saved" once the stored values are back on the page, never before.
      await qc.invalidateQueries({ queryKey: ["texting-registration"] });
      setSaved(true);
      toast.success("Details saved");
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  const submit = useMutation({
    mutationFn: async () => {
      // #970: one contact is required; the second is filed only when
      // something was typed in it.
      const details = registrationDetailsSchema.safeParse({
        ...filed,
        contacts: contactsToFile(form.contacts),
      });
      const einCheck = einSchema.safeParse(ein);
      const einOk = noEin || einCheck.success;
      const blocker = site === "hosted" ? hostedSiteBlocker(hosted) : null;
      const found = {
        ...(details.success ? {} : issuesByField(details.error)),
        ...(blocker ? { website_url: blocker } : {}),
        ...(einOk ? {} : { ein: einCheck.error?.issues[0]?.message ?? "Enter the EIN" }),
      };
      setErrors(found);
      if (!details.success || !einOk || blocker) {
        throw new Error("Some details need fixing. They are marked below.");
      }
      // #985 review: the server also refuses no EIN while the SAVED draft
      // names an LLC, corporation, partnership or nonprofit. Submit is off
      // until the owner says that type was a mistake, so reaching here with
      // No means they did: save the corrected type first.
      if (noEin && savedEntityRefusesNoEin(initial.business_type, filed)) {
        await saveFn({ data: { ...filed, business_type: filed.business_type || undefined } });
      }
      return submitFn({
        data: { details: details.data, ein: noEin ? undefined : einCheck.data },
      });
    },
    onSuccess: (r) => {
      setEin("");
      if (r.error) toast.error(r.error);
      else toast.success(`Submitted. ${UNDER_REVIEW_LINE}.`);
      qc.invalidateQueries({ queryKey: ["texting-registration"] });
    },
    onError: (e: Error) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const setContact = (i: 0 | 1, k: keyof Contact, v: string) =>
    setForm((f) => {
      const contacts = [...f.contacts] as [Contact, Contact];
      contacts[i] = { ...contacts[i], [k]: v };
      // #968: without an EIN the legal name IS contact 1's name.
      if (f.has_ein === false && i === 0) {
        return { ...f, contacts, legal_name: soleProprietorLegalName(contacts[0]) };
      }
      return { ...f, contacts };
    });

  const resubmitting = status === "rejected";
  const busy = save.isPending || submit.isPending;
  const types = useMemo(
    () => Object.entries(BUSINESS_TYPES) as Array<[BusinessType, { label: string }]>,
    [],
  );

  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        submit.mutate();
      }}
      noValidate
    >
      <TextingEinQuestion
        hasEin={!noEin}
        onChange={answerEin}
        pickedEntity={
          entityWithoutEin && form.picked_business_type
            ? BUSINESS_TYPES[form.picked_business_type].label
            : null
        }
        onPickedByMistake={pickedByMistake}
      />

      <Section
        title="Your business"
        hint={
          noEin
            ? "Filed in your own name as a sole proprietor. Your trading name goes under Doing business as."
            : "Enter these exactly as they appear on your IRS EIN letter. Carriers reject a registration whose name does not match."
        }
      >
        <Field
          id="legal_name"
          label={noEin ? "Legal name (your first and last name)" : "Legal business name"}
          error={errors.legal_name}
          hint={noEin ? "From Authorized contact below." : undefined}
        >
          <Input
            id="legal_name"
            value={form.legal_name}
            onChange={(e) => set("legal_name", e.target.value)}
            autoComplete="organization"
            readOnly={noEin}
          />
        </Field>
        <Field id="dba" label="Doing business as (optional)" error={errors.dba}>
          <Input id="dba" value={form.dba} onChange={(e) => set("dba", e.target.value)} />
        </Field>
        <Field id="business_type" label="Business type" error={errors.business_type}>
          <select
            id="business_type"
            className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm touch:min-h-11"
            value={form.business_type}
            onChange={(e) => set("business_type", e.target.value as BusinessType)}
            disabled={noEin}
          >
            <option value="">Choose one</option>
            {types.map(([value, t]) => (
              <option key={value} value={value}>
                {t.label}
              </option>
            ))}
          </select>
        </Field>
        {!noEin && (
        <Field
          id="ein"
          label="EIN"
          error={errors.ein}
          hint={
            resubmitting
              ? "Enter it again to resubmit. We send it to Twilio and keep only the last four digits."
              : "We send it to Twilio and keep only the last four digits."
          }
        >
          <Input
            id="ein"
            value={ein}
            onChange={(e) => setEin(e.target.value)}
            inputMode="numeric"
            autoComplete="off"
            placeholder="12-3456789"
          />
        </Field>
        )}
      </Section>

      <Section
        title="Address"
        hint={
          noEin
            ? "Your business address. Your home address is fine if you work from home."
            : "The business address on file with the IRS."
        }
      >
        <Field id="street" label="Street address" error={errors.street} wide>
          <Input
            id="street"
            value={form.street}
            onChange={(e) => set("street", e.target.value)}
            autoComplete="address-line1"
          />
        </Field>
        <Field id="street2" label="Suite or unit (optional)" error={errors.street2} wide>
          <Input
            id="street2"
            value={form.street2}
            onChange={(e) => set("street2", e.target.value)}
            autoComplete="address-line2"
          />
        </Field>
        <Field id="city" label="City" error={errors.city}>
          <Input
            id="city"
            value={form.city}
            onChange={(e) => set("city", e.target.value)}
            autoComplete="address-level2"
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field id="region" label="State" error={errors.region}>
            <Input
              id="region"
              value={form.region}
              maxLength={2}
              onChange={(e) => set("region", e.target.value.toUpperCase())}
              autoComplete="address-level1"
              placeholder="MI"
            />
          </Field>
          <Field id="postal_code" label="ZIP" error={errors.postal_code}>
            <Input
              id="postal_code"
              value={form.postal_code}
              inputMode="numeric"
              onChange={(e) => set("postal_code", e.target.value)}
              autoComplete="postal-code"
            />
          </Field>
        </div>
      </Section>

      <Section
        title="Website and contact"
        hint={
          site === "hosted"
            ? `Carriers need a website with a Privacy Policy and Terms. Your free ${HOSTED_SITE_HOST} page has both.`
            : "Carriers check that your Privacy Policy and Terms are separate pages on your own website, and that the email is on the same domain."
        }
      >
        <SiteChoicePicker value={site} onChange={setSite} />
        {site === "hosted" ? (
          <HostedSitePanel hosted={hosted} errors={errors} />
        ) : (
          <>
            <Field id="website_url" label="Website" error={errors.website_url} wide>
              <Input
                id="website_url"
                type="url"
                value={form.website_url}
                onChange={(e) => set("website_url", e.target.value)}
                placeholder="https://yourbusiness.com"
              />
            </Field>
            <Field id="privacy_url" label="Privacy Policy page" error={errors.privacy_url}>
              <Input
                id="privacy_url"
                type="url"
                value={form.privacy_url}
                onChange={(e) => set("privacy_url", e.target.value)}
                placeholder="https://yourbusiness.com/privacy"
              />
            </Field>
            <Field id="terms_url" label="Terms page" error={errors.terms_url}>
              <Input
                id="terms_url"
                type="url"
                value={form.terms_url}
                onChange={(e) => set("terms_url", e.target.value)}
                placeholder="https://yourbusiness.com/terms"
              />
            </Field>
          </>
        )}
        <Field
          id="business_email"
          label="Business email"
          error={errors.business_email}
          hint={
            site === "hosted"
              ? "Any email you check works, Gmail included."
              : "On your website's domain."
          }
        >
          <Input
            id="business_email"
            type="email"
            value={form.business_email}
            onChange={(e) => set("business_email", e.target.value)}
            autoComplete="email"
          />
        </Field>
        <Field id="business_phone" label="Business phone" error={errors.business_phone}>
          <Input
            id="business_phone"
            type="tel"
            value={form.business_phone}
            onChange={(e) => set("business_phone", e.target.value)}
            autoComplete="tel"
          />
        </Field>
      </Section>

      {([0, 1] as const).map((i) => (
        <Section
          key={i}
          title={i === 0 ? "Authorized contact" : "Second authorized contact (optional)"}
          hint={
            i === 0
              ? "Someone carriers can reach about this registration, usually you."
              : "Only if someone else at the business should be on file too. Leave it empty to file one contact."
          }
        >
          <Field id={`c${i}-first`} label="First name" error={errors[`contacts.${i}.first_name`]}>
            <Input
              id={`c${i}-first`}
              value={form.contacts[i].first_name}
              onChange={(e) => setContact(i, "first_name", e.target.value)}
            />
          </Field>
          <Field id={`c${i}-last`} label="Last name" error={errors[`contacts.${i}.last_name`]}>
            <Input
              id={`c${i}-last`}
              value={form.contacts[i].last_name}
              onChange={(e) => setContact(i, "last_name", e.target.value)}
            />
          </Field>
          <Field id={`c${i}-title`} label="Job title" error={errors[`contacts.${i}.title`]}>
            <Input
              id={`c${i}-title`}
              value={form.contacts[i].title}
              onChange={(e) => setContact(i, "title", e.target.value)}
              placeholder="Owner"
            />
          </Field>
          <Field id={`c${i}-email`} label="Email" error={errors[`contacts.${i}.email`]}>
            <Input
              id={`c${i}-email`}
              type="email"
              value={form.contacts[i].email}
              onChange={(e) => setContact(i, "email", e.target.value)}
            />
          </Field>
          <Field id={`c${i}-phone`} label="Mobile phone" error={errors[`contacts.${i}.phone`]}>
            <Input
              id={`c${i}-phone`}
              type="tel"
              value={form.contacts[i].phone}
              onChange={(e) => setContact(i, "phone", e.target.value)}
            />
          </Field>
        </Section>
      ))}

      {errors.contacts && <p className="text-xs text-destructive">{errors.contacts}</p>}

      <div className="space-y-3 rounded-lg border bg-muted/40 p-4 text-xs text-muted-foreground">
        <p>
          When you submit, we create a Twilio account for your business, register your business
          profile, buy a toll-free number in that account, and file its verification with your
          details. This page then shows “{UNDER_REVIEW_LINE}”. Your number cannot send texts until
          it is switched on, and we tell you the moment it is.
        </p>
        {!isOwner && (
          <p className="font-medium text-foreground">
            Only the owner can submit. You can save the details for them.
          </p>
        )}
        {site === "hosted" && (
          <p className="font-medium text-foreground" data-testid="texting-read-policies">
            {HOSTED_POLICIES_LINE}
          </p>
        )}
      </div>

      <TextingFilingReview
        dba={form.dba}
        legalName={form.legal_name}
        businessEmail={form.business_email}
        websiteUrl={form.website_url}
      />

      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || !isOwner || needsAddon || entityWithoutEin}>
          {submit.isPending
            ? "Submitting…"
            : resubmitting
              ? "Resubmit to carriers"
              : "Submit to carriers"}
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => save.mutate()}>
          {save.isPending ? "Saving…" : "Save details"}
        </Button>
        <SaveStatus dirty={dirty} saved={saved} />
      </div>
      {leaveDialog}
    </form>
  );
}

/** #969: which website the registration files. The hosted page first, and
 *  preselected; the owner's own website is the option. */
function SiteChoicePicker({
  value,
  onChange,
}: {
  value: SiteChoice;
  onChange: (v: SiteChoice) => void;
}) {
  const choices: Array<[SiteChoice, string, string]> = [
    [
      "hosted",
      `Use my free ${HOSTED_SITE_HOST} page`,
      "We file your listing with its own Privacy Policy and Terms pages. Nothing to build.",
    ],
    [
      "own",
      "I have my own website",
      "It needs a Privacy Policy and Terms on its own domain, and an email on that domain.",
    ],
  ];
  return (
    <div
      role="radiogroup"
      aria-label="Website for texting"
      className="grid gap-2 sm:col-span-2"
      data-testid="texting-site-choice"
    >
      {choices.map(([v, label, detail]) => (
        <label
          key={v}
          className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-md border p-3 text-sm ${
            value === v ? "border-primary bg-primary/5" : "bg-background"
          }`}
        >
          <input
            type="radio"
            name="texting-site"
            value={v}
            checked={value === v}
            onChange={() => onChange(v)}
            className="mt-0.5 h-4 w-4 shrink-0"
          />
          <span className="min-w-0">
            <span className="block font-medium">{label}</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">{detail}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

/** #969: the three hosted URLs the filing will use, or what is missing. */
function HostedSitePanel({
  hosted,
  errors,
}: {
  hosted: HostedSite | null;
  errors: Record<string, string>;
}) {
  const blocker = hostedSiteBlocker(hosted);
  const urls = hosted?.slug
    ? siteFields({ website_url: "", privacy_url: "", terms_url: "" }, "hosted", hosted)
    : null;
  const fieldError = errors.website_url || errors.privacy_url || errors.terms_url;
  return (
    <div className="min-w-0 space-y-2 text-xs sm:col-span-2" data-testid="texting-hosted-site">
      {urls && (
        <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
          {(
            [
              ["Website", urls.website_url],
              ["Privacy Policy", urls.privacy_url],
              ["Terms", urls.terms_url],
            ] as const
          ).map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="min-w-0 font-mono">
                {/* #969 review: the owner reads the policy that speaks for
                    their business, so each address opens in a new tab. */}
                <a
                  href={v}
                  target="_blank"
                  rel="noreferrer"
                  className="text-primary underline underline-offset-2 [overflow-wrap:anywhere]"
                >
                  {/* A long address breaks after a "/" or a ".", not in the
                      middle of a word (390px read "mypets.ser" / "vices").
                      overflow-wrap:anywhere is only the fallback for one
                      segment wider than the line. The text is still the
                      whole address. */}
                  {v.split(/(?<=[/.])/).map((part, i) => (
                    <Fragment key={i}>
                      {part}
                      <wbr />
                    </Fragment>
                  ))}
                </a>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {blocker ? (
        <p className="flex items-start gap-2 text-amber-700 dark:text-amber-500">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0">
            {blocker}{" "}
            <Link to="/settings/directory" className="underline">
              Open Directory
            </Link>
          </span>
        </p>
      ) : (
        <p className="text-muted-foreground">
          These pages are public, with no sign-in, so carriers can open them.
        </p>
      )}
      {fieldError && fieldError !== blocker && (
        <p className="text-destructive" role="alert">
          {fieldError}
        </p>
      )}
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset className="space-y-3 rounded-lg border bg-card p-4">
      <legend className="px-1 text-sm font-medium">{title}</legend>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      <div className="grid gap-3 sm:grid-cols-2">{children}</div>
    </fieldset>
  );
}

function Field({
  id,
  label,
  error,
  hint,
  wide,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  hint?: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`min-w-0 space-y-1 ${wide ? "sm:col-span-2" : ""}`}>
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      {children}
      {hint && !error && <p className="text-xs text-muted-foreground">{hint}</p>}
      {error && (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
