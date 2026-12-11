import { useSingleFlight } from "@/lib/single-flight";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { toastNotSent } from "@/lib/send-report";
import { CheckCircle2, Circle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { AddressAutocomplete } from "@/components/AddressAutocomplete";
import { useServiceLines } from "@/components/CommercialOnly";
import { ServiceLinesChoices } from "@/components/ServiceLinesChoices";
import { DayEndPanel } from "@/components/SetupDayEndPanel";
import { businessAddressForDumpSite } from "@/lib/setup-dump-site";
import { WalkPricesForm } from "@/components/SetupWalkPrices";
import { GroomSetupForm, StayPricesForm, TrainingSetupForm } from "@/components/SetupLinePrices";
import { ServiceAreaOnlyForm } from "@/components/SetupServiceArea";
import { SetupFirstCleanupChoice } from "@/components/SetupFirstCleanupChoice";
import { BusinessSaveButton, SETUP_BUSINESS_FORM_ID } from "@/components/SetupBusinessSave";
import {
  rememberSavedBusiness,
  SETUP_BUSINESS_SAVE_KEY,
  useSetupBusinessBusy,
  type SetupBusinessWritten,
} from "@/lib/setup-business-saved";
import {
  businessStepProblem,
  SERVICES_NEEDED_HINT,
  showServicesNeededHint,
} from "@/lib/setup-business-problem";
import { useMyRole, usePermissions } from "@/hooks/useMyRole";
import { useMyProfile } from "@/hooks/useMyProfile";
import { prefetchSetupBusinessStep, SETTINGS_PREFETCH_STALE_MS } from "@/lib/settings-prefetch";
import { useFormDraft } from "@/hooks/useFormDraft";
import { reconcileSetupBusinessDraft, setupBusinessStored } from "@/lib/setup-business-draft";
import { DraftRestoredNotice } from "@/components/DraftRestoredNotice";
import { SetupFooterSlot, SetupStepFooter, SetupStepPrimary } from "@/components/SetupStepFooter";
import {
  invalidateOnboardingStatus,
  ONBOARDING_STATUS_KEY,
  useOnboardingStatus,
} from "@/hooks/useOnboardingStatus";
import {
  ONBOARDING_STEP_IDS,
  type OnboardingStep,
  type OnboardingStepId,
  type PricePart,
} from "@/lib/onboarding.functions";
import {
  getMyOrg,
  getOrgBranding,
  setPortalSlug,
  suggestPortalSlug,
  updateOrgBranding,
} from "@/lib/org.functions";
import {
  officeEmailPrefill,
  officeEmailWrite,
  portalSlugPrefill,
  portalSlugWrite,
} from "@/lib/setup-prefill";
import { slugify } from "@/lib/portal-slug";
import { linkOrigin } from "@/lib/app-origin";
import { countryFromAddress } from "@/lib/distance-unit";
import { setRequireCompletionPhoto, setServiceLines } from "@/lib/org-features.functions";
import { setupCompletionPhotoChoice } from "@/lib/new-business-defaults";
import { dayEndQuestion, setupAsksServiceLines, type ServiceLine } from "@/lib/service-lines";
import {
  SETUP_WORKDAY_DEFAULTS,
  businessSaveBlocked,
  workdayField,
  workdayWriteFor,
  workdayWriteProblem,
} from "@/lib/setup-workday";
import {
  preselectedServiceLines,
  requestedServiceLine,
  setupStartingLines,
} from "@/lib/signup-service";
import { useServiceLineAvailability } from "@/hooks/useServiceLineAvailability";
import { getDispatchSettings, updateDispatchSettings } from "@/lib/visits.functions";
import { createZone, geocodePostal } from "@/lib/zones.functions";
import { setupAreaCenter, setupAreaZipValue, zip5, zipFromAddress } from "@/lib/setup-area-center";
import { serviceAreaStepProblem } from "@/lib/setup-area-problem";
import { setupZoneOverride } from "@/lib/standard-price";
import { getFirstCleanupPricing, setFirstCleanupPricing } from "@/lib/first-cleanup.functions";
import { getStandardPricing, updateFrequencyMultipliers } from "@/lib/subscriptions.functions";
import { FIRST_CLEANUP_MODE_LABEL } from "@/lib/first-cleanup";
import { formatMultiplier, type MultiplierFrequency } from "@/lib/frequency-multipliers";
import {
  SETUP_MULTIPLIER_FREQUENCIES,
  firstCleanupPricingFromSetup,
  setupFirstCleanupStart,
  setupFirstCleanupCents,
  setupMultipliers,
  storedMultiplier,
  type SetupFirstCleanup,
} from "@/lib/setup-pricing";
import {
  adoptSetupAreaPrice,
  getSetupStarterService,
  renameSetupStarterService,
} from "@/lib/setup-price.functions";
import { PET_WASTE_SERVICE_NAME, SERVICE_NAME_MAX } from "@/lib/services";
import { stepSave } from "@/lib/setup-step-save";
import { createOrgInvite, listStaffAddresses, setStaffRouting } from "@/lib/users.functions";
import { upsertFacility } from "@/lib/stations.functions";
import { getStripeConnectStatus } from "@/lib/stripe-connect.functions";
import {
  deviceTimezone,
  suggestSetupTimezone,
  timezoneFromUsAddress,
  timezoneOptions,
} from "@/lib/org-timezone";
import { DEFAULT_ORG_TIMEZONE } from "@/lib/org-day";
import {
  closeSetupGuide,
  nextOpenStep,
  openSetupGuide,
  readRememberedStep,
  readSkippedSteps,
  rememberSkippedStep,
  rememberStep,
  startingStep,
  stepsFor,
  useSetupGuide,
} from "@/lib/setup-guide";
import { titleHead } from "@/lib/page-title";
import { SetupWorkdayLine } from "@/components/SetupWorkdayLine";
import { setupProgressPct } from "@/lib/setup-progress";
import { APP_NAME } from "@/lib/scoop";
import { SETUP_VERIFY_EMAIL_FIRST } from "@/lib/verify-email-copy";
import { ResendVerificationButton } from "@/components/ResendVerificationButton";

// ── THE GUIDED SETUP ──────────────────────────────────────────────────────
//
// Six steps, each done HERE rather than described: at the end of them the
// business has an address and a time zone, a price, a client, somebody who
// runs the route, a place the route ends, and (if they want it now) payouts.
// The step list and whether each is done come from getOnboardingStatus, the
// same call the dashboard checklist draws, so the two cannot disagree.
//
// It replaced a spotlight tour that floated over the app and, on every
// tablet and desktop width, placed its own Next button off the top of the
// screen at step 6; see src/lib/setup-guide.ts. This is a page, so every control is an ordinary button in the document flow, and
// the step lives in the URL: a reload, or a trip to /clients/new and back,
// lands on the same step.

const STEP_IDS = ONBOARDING_STEP_IDS as readonly string[];

export const Route = createFileRoute("/_authenticated/setup")({
  head: () => titleHead("Set up your business"),
  validateSearch: (
    s: Record<string, unknown>,
  ): { step?: OnboardingStepId; service?: ServiceLine } => ({
    step:
      typeof s.step === "string" && STEP_IDS.includes(s.step)
        ? (s.step as OnboardingStepId)
        : undefined,
    // The line a visitor came for (site-r2-03). Only an offered id survives;
    // step 1 preselects it in place of the bare pet-waste default.
    service: requestedServiceLine(s.service),
  }),
  loaderDeps: ({ search }) => ({ step: search.step }),
  // #1230: step 1's reads start beside the setup progress, not after it.
  loader: ({ context, deps }) => {
    prefetchSetupBusinessStep(context.queryClient, context.organization?.role, deps.step);
  },
  component: SetupPage,
});

function SetupPage() {
  const { role } = useMyRole();
  const navigate = useNavigate({ from: "/setup" });
  const { step: stepParam } = Route.useSearch();
  const guide = useSetupGuide();
  const qc = useQueryClient();
  const { data } = useOnboardingStatus();

  const steps = useMemo(() => stepsFor(data?.steps ?? [], role), [data, role]);
  const current = useMemo(() => {
    if (!steps.length) return null;
    const wanted =
      stepParam ??
      startingStep(steps, readRememberedStep(guide.userId), readSkippedSteps(guide.userId));
    return steps.find((s) => s.id === wanted) ?? steps[0];
  }, [steps, stepParam, guide.userId]);

  // Opening /setup at all is choosing the guide, including from a bookmark
  // or the checklist after "Not now". Once, when the phase first resolves:
  // "Finish later" closes the guide while this page is still mounted, and a
  // reopen on every change would undo it before the navigation lands.
  const reopenChecked = useRef(false);
  useEffect(() => {
    if (guide.phase === "unknown" || reopenChecked.current) return;
    reopenChecked.current = true;
    if (guide.phase === "closed") openSetupGuide();
  }, [guide.phase]);

  // The step is the URL's; this keeps the device record in step with it so
  // the banner elsewhere can say where they were.
  useEffect(() => {
    if (current) rememberStep(guide.userId, current.id);
  }, [current, guide.userId]);

  if (!data || !role) {
    return (
      <div>
        <h1 className="text-2xl font-semibold">Set up your business</h1>
        <p className="text-sm text-muted-foreground">Loading your setup…</p>
      </div>
    );
  }

  if (!current) {
    return (
      <div>
        <h1 className="text-2xl font-semibold">Set up your business</h1>
        <p className="text-sm text-muted-foreground">
          There is nothing here for your role to set up. The owner of the business can do it.
        </p>
      </div>
    );
  }

  const index = steps.findIndex((s) => s.id === current.id);
  const isFirst = index === 0;
  const isLast = index === steps.length - 1;
  const completed = steps.filter((s) => s.done).length;

  const goTo = (id: OnboardingStepId) => navigate({ search: { step: id }, replace: false });

  const finish = () => {
    closeSetupGuide();
    toast.success(
      completed === steps.length
        ? "Your business is set up."
        : "Setup saved. The rest is on your dashboard whenever you want it.",
    );
    void navigate({ to: "/dashboard" });
  };

  const forward = () => {
    // Moving past a step that is still open is "Skip for now" (#1043-7).
    if (!current.done) rememberSkippedStep(guide.userId, current.id);
    if (isLast) return finish();
    goTo(steps[index + 1].id);
  };

  // A step's own form saved: refresh the list, then move on to the next step
  // still open (not merely the next one, which may already be done). A step
  // with parts is done when the server says every part is, never because one
  // form on it saved.
  const saved = async () => {
    await invalidateOnboardingStatus(qc);
    const fresh = qc.getQueryData<typeof data>(ONBOARDING_STATUS_KEY);
    const list = stepsFor(fresh?.steps ?? steps, role).map((s) =>
      s.id === current.id && !s.parts ? { ...s, done: true } : s,
    );
    const next = nextOpenStep(list, current.id);
    if (next) goTo(next);
    else finish();
  };

  const finishLater = () => {
    closeSetupGuide();
    void navigate({ to: "/dashboard" });
  };

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">Set up your business</h1>
          <p className="text-sm text-muted-foreground">
            {completed} of {steps.length} done. Each step takes a minute, and you can come back to
            any of them.
          </p>
        </div>
        <Button variant="ghost" onClick={finishLater} data-setup-action="later">
          Finish later
        </Button>
      </div>

      {/* The workday, when step 1 is done and not on screen (#987). */}
      {steps.find((s) => s.id === "business")?.done && current.id !== "business" && (
        <SetupWorkdayLine onChange={() => goTo("business")} />
      )}

      <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,42rem)] lg:items-start">
        {/* The step list. Every step is reachable from here at any time, so
            no step can strand anybody: a step they cannot finish today is
            one tap away from the next. */}
        <nav aria-label="Setup steps" className="min-w-0">
          <div className="lg:hidden">
            <Progress value={setupProgressPct(steps)} aria-label="Setup progress" />
          </div>
          <ol className="hidden space-y-1 lg:block">
            {steps.map((s, i) => (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => goTo(s.id)}
                  aria-current={s.id === current.id ? "step" : undefined}
                  className={`flex min-h-11 w-full items-center gap-2 rounded-md px-3 text-start text-sm ${
                    s.id === current.id ? "bg-muted font-medium" : "hover:bg-muted/60"
                  }`}
                >
                  {s.done ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                  ) : (
                    <Circle className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  )}
                  <span className="min-w-0 truncate">
                    {i + 1}. {s.label}
                  </span>
                  {s.done && <span className="sr-only">(done)</span>}
                </button>
              </li>
            ))}
          </ol>
        </nav>

        <section
          className="min-w-0 rounded-lg border bg-card p-4 pb-0 md:p-5 md:pb-0"
          data-setup-step={current.id}
          aria-labelledby="setup-step-title"
        >
          <p className="text-xs text-muted-foreground">
            Step {index + 1} of {steps.length}
          </p>
          <h2 id="setup-step-title" className="mt-0.5 text-lg font-semibold">
            {current.label}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{current.description}</p>
          {current.done && (
            <p className="mt-2 flex items-center gap-1.5 text-sm font-medium text-primary">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden /> Done. You can change it
              here, or move on.
            </p>
          )}

          {/* The way forward is ALWAYS here, done or not, and always ON
              SCREEN: a step taller than a phone still has Back and Next under
              the thumb. "Skip for now" is not a failure path: every step can
              be finished later from the checklist. A step's own Save is drawn
              in the same bar (SetupStepFooter, #771), so the bar never covers
              it. */}
          <SetupFooterSlot>
            <div className="mt-4">
              <StepPanel step={current} onSaved={saved} />
            </div>
            <SetupStepFooter
              isFirst={isFirst}
              isLast={isLast}
              done={current.done}
              onBack={() => goTo(steps[index - 1].id)}
              onForward={forward}
            />
          </SetupFooterSlot>
        </section>
      </div>
    </>
  );
}

function StepPanel({ step, onSaved }: { step: OnboardingStep; onSaved: () => void }) {
  if (step.to === "/settings/services")
    return (
      <div className="space-y-3">
        <p>{step.description}</p>
        <Button asChild>
          <Link to="/settings/services">{step.cta}</Link>
        </Button>
      </div>
    );
  switch (step.id) {
    case "business":
      return <BusinessPanel onSaved={onSaved} alreadyDone={step.done} />;
    case "zones":
      return <PricingPanel step={step} onSaved={onSaved} />;
    case "clients":
      return <ClientsPanel step={step} />;
    case "staff":
      return <StaffPanel onSaved={onSaved} />;
    case "dump_site":
      return <EndOfDayPanel done={step.done} onSaved={onSaved} />;
    case "payouts":
      return <PayoutsPanel />;
    case "texting":
      return <TextingPanel done={step.done} />;
  }
}

function PricingPanel({ step, onSaved }: { step: OnboardingStep; onSaved: () => void }) {
  const { lines, petWaste } = useServiceLines();
  if (step.parts) return <PricesPanel step={step} parts={step.parts} onSaved={onSaved} />;
  // A walking business prices its walks here, not on a page it has to be
  // sent to (#769).
  if (!petWaste && lines.includes("dog_walking") && !lines.includes("mobile_grooming"))
    return <WalkPricesForm done={step.done} onSaved={onSaved} />;
  // And a groomer, a sitter or a trainer prices theirs here too (#959).
  if (lines.includes("mobile_grooming"))
    return <GroomSetupForm done={step.done} onSaved={onSaved} />;
  if (!petWaste && lines.includes("pet_sitting"))
    return <StayPricesForm done={step.done} onSaved={onSaved} />;
  if (!petWaste && lines.includes("training"))
    return <TrainingSetupForm done={step.done} onSaved={onSaved} />;
  return <ServiceAreaPanel step={step} onSaved={onSaved} />;
}

/** The parts of a multi-line price step asked on /setup itself (#769, #959). */
const INLINE_PARTS: readonly PricePart["id"][] = ["area", "walks", "stays", "grooms", "lessons"];

const fieldClass = "space-y-1.5";

// ── 1. The business ────────────────────────────────────────────────────────

/** The id of step 1's "what is still missing" message (#942). */
const BUSINESS_ERROR_ID = "setup-business-error";
const SERVICES_HINT_ID = "setup-services-needed";
/** A field step 1's message names is outlined in red as well (#942). */
const INVALID_FIELD = "aria-[invalid=true]:border-destructive";

function BusinessPanel({ onSaved, alreadyDone }: { onSaved: () => void; alreadyDone: boolean }) {
  const qc = useQueryClient();
  const brandingFn = useServerFn(getOrgBranding);
  const saveBrandingFn = useServerFn(updateOrgBranding);
  const dispatchFn = useServerFn(getDispatchSettings);
  const saveDispatchFn = useServerFn(updateDispatchSettings);
  const brandingQ = useQuery({
    queryKey: ["org-branding"],
    queryFn: () => brandingFn(),
    staleTime: SETTINGS_PREFETCH_STALE_MS,
  });
  const dispatchQ = useQuery({
    queryKey: ["dispatch-settings"],
    queryFn: () => dispatchFn(),
    staleTime: SETTINGS_PREFETCH_STALE_MS,
  });
  const saveLinesFn = useServerFn(setServiceLines);
  const savePhotoFn = useServerFn(setRequireCompletionPhoto);
  const { can } = usePermissions();
  const { lines: savedLines, known: linesKnown } = useServiceLines();
  const { service: requestedLine } = Route.useSearch();
  const availability = useServiceLineAvailability();

  // null until the owner touches it: the rows show what is stored (pet waste
  // removal for a new business, the column's default), and only a CHANGE is
  // written. Saving an untouched answer could write the fail-open default
  // over a real one whose read merely failed.
  const [lines, setLines] = useState<ServiceLine[] | null>(null);
  // The completion-photo rule (#1151): null until the owner touches it.
  const [photo, setPhoto] = useState<boolean | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [phone, setPhone] = useState<string | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [tz, setTz] = useState<string | null>(null);
  const [dayStart, setDayStart] = useState<string | null>(null);
  const [dayEnd, setDayEnd] = useState<string | null>(null);
  // The client portal's address and the office email (D14): asked here,
  // prefilled, so Settings > Client portal is not left with an empty address
  // and a reply-to nobody reads. null until touched, like the rest.
  const [officeEmail, setOfficeEmail] = useState<string | null>(null);
  const [portalSlug, setPortalSlugText] = useState<string | null>(null);
  const { authEmail } = useMyProfile();
  const orgFn = useServerFn(getMyOrg);
  const orgQ = useQuery({ queryKey: ["my-org"], queryFn: () => orgFn(), staleTime: 60_000 });
  const savedSlug = (orgQ.data?.organization as { portal_slug?: string | null } | undefined)
    ?.portal_slug;
  const setSlugFn = useServerFn(setPortalSlug);
  const suggestSlugFn = useServerFn(suggestPortalSlug);
  // Kept on the device as it is typed (gaps-r2-12): a reload used to clear
  // the services ticked, the phone, the address and the zone. Only what was
  // touched is kept, the same null-means-untouched values as above.
  const draft = useFormDraft({
    form: "setup-business",
    value: { lines, name, phone, address, tz, dayStart, dayEnd, officeEmail, portalSlug },
    // Read back against what is saved (#770): a draft cannot untick a saved
    // line, and one that only repeats what is stored is no draft.
    ready: linesKnown && !brandingQ.isPending && !dispatchQ.isPending && !orgQ.isPending,
    restore: (saved) => {
      const stored = setupBusinessStored(brandingQ.data, dispatchQ.data?.settings, savedSlug);
      const ctx = { alreadyDone, savedLines, linesKnown, stored };
      const d = reconcileSetupBusinessDraft(saved, ctx);
      if (!d) return false;
      setLines(d.lines);
      setName(d.name);
      setPhone(d.phone);
      setAddress(d.address);
      setTz(d.tz);
      setDayStart(d.dayStart ?? null);
      setDayEnd(d.dayEnd ?? null);
      setOfficeEmail(d.officeEmail ?? null);
      setPortalSlugText(d.portalSlug ?? null);
    },
    reset: () => {
      setLines(null);
      setName(null);
      setPhone(null);
      setAddress(null);
      setTz(null);
      setDayStart(null);
      setDayEnd(null);
      setOfficeEmail(null);
      setPortalSlugText(null);
    },
  });

  const b = brandingQ.data;
  const nameVal = name ?? b?.name ?? "";
  const phoneVal = phone ?? b?.contact_phone ?? "";
  const addressVal = address ?? b?.contact_address ?? "";
  const officeEmailVal =
    officeEmail ?? officeEmailPrefill({ saved: b?.contact_email, ownerEmail: authEmail });
  const portalSlugVal = portalSlug ?? portalSlugPrefill({ saved: savedSlug, name: nameVal });
  const savedTz = (dispatchQ.data?.settings as { timezone?: string | null } | undefined)?.timezone;
  // The device's zone, or the address's, unless somebody already chose one
  // (#654: this read `savedTz ?? Chicago`, and savedTz was the column default).
  // Once this step is done the stored zone is a choice, Chicago included, so a
  // reopened setup on a phone in Detroit shows it and does not rewrite it.
  const tzVal =
    tz ??
    (alreadyDone
      ? (savedTz ?? DEFAULT_ORG_TIMEZONE)
      : suggestSetupTimezone({ saved: savedTz, device: deviceTimezone(), address: addressVal }));
  const writeTz = tz !== null || !alreadyDone;
  // Before an address gives a zone, the preselected one is only a guess: the
  // browser's zone, a zone signup stored, or the default (#1230 item 4). Say
  // so without naming a source that may be wrong, so "Pacific (Los Angeles)"
  // on a laptop does not read as a settled answer. An address whose state is
  // spelled out ("Michigan") gives no zone, so the line stays: check it.
  const tzIsGuess = tz === null && !alreadyDone && !timezoneFromUsAddress(addressVal);
  // The workday (#769): shown prefilled with what is stored (the column's
  // 08:00-17:00 for a new business) and saved with the step, so the hours
  // every arrival window is computed from are hours the owner has seen.
  const dispatch = dispatchQ.data?.settings as
    { workday_start?: string | null; workday_end?: string | null } | undefined;
  const dayStartVal =
    dayStart ?? workdayField(dispatch?.workday_start, SETUP_WORKDAY_DEFAULTS.start);
  const dayEndVal = dayEnd ?? workdayField(dispatch?.workday_end, SETUP_WORKDAY_DEFAULTS.end);
  // Each hour only when it is the owner's answer: typed, or read back and
  // shown (workdayWriteFor, #797 review).
  const workdayWrite = workdayWriteFor({
    typedStart: dayStart,
    typedEnd: dayEnd,
    loaded: dispatchQ.isSuccess,
    start: dayStartVal,
    end: dayEndVal,
  });
  // A visitor who came for one line (?service=, site-r2-03) sees that line
  // ticked instead of the bare pet-waste default. Only once the stored answer
  // is actually known and before this step is done, so it can never write over
  // a real answer whose read failed, or over one already chosen.
  const mayPreselect = linesKnown && !alreadyDone;
  // With no valid request, a business still holding the column's default has
  // not answered the question (F-06): pet waste was shown ticked to a groomer
  // or a trainer, who saved it without reading. It starts with nothing ticked
  // and has to pick (setupStartingLines).
  const startingLines = mayPreselect
    ? setupStartingLines({
        unanswered: setupAsksServiceLines(savedLines, linesKnown, alreadyDone),
        saved: savedLines,
        requested: requestedLine,
        preselected: preselectedServiceLines(savedLines, requestedLine, availability),
      })
    : savedLines;
  const linesVal = lines ?? startingLines;
  const linesChanged =
    (lines !== null || mayPreselect) &&
    (linesVal.length !== savedLines.length || linesVal.some((l) => !savedLines.includes(l)));
  const photoChoice = setupCompletionPhotoChoice({
    stored: (orgQ.data?.organization as { require_completion_photo?: boolean | null } | undefined)
      ?.require_completion_photo,
    savedLines,
    lines: linesVal,
    typed: photo,
    alreadyDone,
  });

  // What the step still needs (#942). Save is never disabled for it: pressed,
  // it says which field in words, beside the form (role=alert) as step 2 does
  // (#881), and not only in a four-second toast at the top of the screen.
  // Shown from the first press on and read live after that, so ticking a
  // service or typing the address takes the message away as it is fixed.
  const problem = businessStepProblem({
    lines: linesVal,
    address: addressVal,
    workday: workdayWriteProblem(workdayWrite),
    officeEmail: officeEmailVal,
  });
  const [pressed, setPressed] = useState(0);
  const [saveFailure, setSaveFailure] = useState<string | null>(null);
  const shownProblem = pressed > 0 ? problem : null;
  const message = shownProblem?.message ?? saveFailure;
  const invalid = (field: NonNullable<typeof problem>["field"]) => shownProblem?.field === field;
  const describe = (field: NonNullable<typeof problem>["field"]) =>
    invalid(field) ? BUSINESS_ERROR_ID : undefined;
  const servicesHint = showServicesNeededHint({
    lines: linesVal,
    known: linesKnown,
    servicesAlertShown: invalid("services"),
  });
  // Brought to the middle of the screen on each refused press: it sits at the
  // end of the form, which on a phone is under the sticky bar Save is in.
  const messageRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (pressed > 0) messageRef.current?.scrollIntoView({ block: "center" });
  }, [pressed]);
  useEffect(() => {
    if (saveFailure) messageRef.current?.scrollIntoView({ block: "center" });
  }, [saveFailure]);

  // Refreshed on failure too (stepSave): the writes run in turn, so a
  // failure in a later one leaves the earlier ones saved, and Settings must
  // show them.
  const busy = useSetupBusinessBusy();
  const m = useMutation(
    stepSave({
      qc,
      mutationKey: SETUP_BUSINESS_SAVE_KEY,
      save: async (): Promise<SetupBusinessWritten> => {
        // First, because it decides what the later steps ask: a business that
        // does not run pet waste is asked where its day ends, not for a dump
        // site.
        // atSetup: the lines a new business picks here also pick its
        // completion-photo default (#915); the server re-checks it is new.
        if (linesChanged) await saveLinesFn({ data: { lines: linesVal, atSetup: !alreadyDone } });
        // The owner's own pick, after the lines so it wins over the default
        // they may have just moved (#1151). Untouched, nothing is written.
        if (photoChoice.write !== null)
          await savePhotoFn({ data: { required: photoChoice.write } });
        // The country, when the address says it plainly ("TX 78701" is US) and
        // nobody has chosen one yet: it decides miles or km on the board
        // (#496). A choice made in Settings > Business is never overwritten.
        const country = b?.country ? undefined : (countryFromAddress(addressVal) ?? undefined);
        // Untouched, a business with no office email gets the owner's own
        // sign-in email (D14); a saved one is never overwritten untouched.
        const officeEmailToSave = officeEmailWrite({
          saved: b?.contact_email,
          typed: officeEmail,
          ownerEmail: authEmail,
        });
        const branding = {
          name: nameVal.trim() || undefined,
          contactPhone: phoneVal.trim() || null,
          contactAddress: addressVal.trim() || null,
          country,
          contactEmail: officeEmailToSave,
        };
        await saveBrandingFn({ data: branding });
        // The workday (#769) rides the same write, each hour only when it is
        // known (workdayWrite); the zone only when writeTz says so, as before.
        const dispatchWrite = { ...(writeTz ? { timezone: tzVal } : {}), ...workdayWrite };
        if (Object.keys(dispatchWrite).length > 0) await saveDispatchFn({ data: dispatchWrite });
        // After the name, so a suggested address is the name just saved. A
        // typed address goes through setPortalSlug, which refuses one that is
        // taken; an untouched one through suggestPortalSlug, which picks the
        // nearest free one, so another business's name never blocks this step.
        const slugWrite = portalSlugWrite({ saved: savedSlug, typed: portalSlug });
        const slug =
          slugWrite.kind === "set"
            ? await setSlugFn({ data: { slug: slugWrite.slug } })
            : slugWrite.kind === "suggest"
              ? await suggestSlugFn()
              : undefined;
        return {
          branding,
          dispatch: dispatchWrite,
          lines: linesChanged ? linesVal : undefined,
          requireCompletionPhoto: photoChoice.write ?? undefined,
          portalSlug: slug?.slug ?? undefined,
        };
      },
      refresh: [
        ["org-branding"],
        ["dispatch-settings"],
        ["my-org"],
        ...(linesChanged ? [["my-org-features"], ["services"]] : []),
        ...(photoChoice.write !== null ? [["my-org-features"]] : []),
      ],
      saved: (written) => {
        rememberSavedBusiness(qc, written);
        draft.clear();
        setOfficeEmail(null);
        setPortalSlugText(null);
        toast.success("Business details saved");
        if (linesChanged) setLines(null);
        setPhoto(null);
        setPressed(0);
        setSaveFailure(null);
      },
      onFailed: setSaveFailure,
      onSaved,
    }),
  );

  return (
    <form
      id={SETUP_BUSINESS_FORM_ID}
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        // Enter in a field submits too; the held button alone does not stop it.
        if (businessSaveBlocked(busy.saving, dispatchQ, busy.refreshing)) return;
        // Every refusal is said twice: a toast, and beside the form where it
        // stays until it is fixed (#942, as step 2 does since #881).
        if (problem) {
          setPressed((n) => n + 1);
          toast.error(problem.message);
          return;
        }
        setSaveFailure(null);
        m.mutate();
      }}
    >
      {draft.restored && <DraftRestoredNotice onDiscard={draft.discard} />}
      {/* "Which services do you offer?" (organizations.service_lines), first
          in this form. It belongs in this step rather than a seventh one,
          because it changes what the later steps ask: a dog walker's "where
          the day ends" is not a dump site. */}
      <fieldset
        className={`${fieldClass} ${invalid("services") ? "[&_ul]:border-destructive" : ""}`}
        data-setup-service-lines
        aria-invalid={invalid("services") || undefined}
        aria-describedby={describe("services") ?? (servicesHint ? SERVICES_HINT_ID : undefined)}
      >
        <legend className="text-sm font-medium">Which services do you offer?</legend>
        <p className="pb-1.5 text-xs text-muted-foreground">
          {APP_NAME} shows the tools for the services you run. You can change this later in
          Settings.
        </p>
        {/* #1230 item 1: nothing starts ticked (F-06), so say before Save
            that the step needs one, not only in the alert after it. */}
        {servicesHint && (
          <p
            id={SERVICES_HINT_ID}
            className="pb-1.5 text-xs font-medium text-foreground"
            data-setup-services-needed
          >
            {SERVICES_NEEDED_HINT}
          </p>
        )}
        <ServiceLinesChoices
          idPrefix="setup-service-line"
          lines={linesVal}
          onChange={setLines}
          disabled={!linesKnown || !can("manage_settings") || m.isPending}
        />
      </fieldset>
      {/* The completion-photo rule (#1151): it blocked a new scooper's first
          office complete and setup never said it existed. Preselected by the
          #915 default for the services ticked; a pick is the owner's and is
          never moved by a later change of services. */}
      <div className={`${fieldClass} flex items-start justify-between gap-4`}>
        <div>
          <Label htmlFor="setup-require-completion-photo" className="text-sm font-medium">
            Require a completion photo to finish a visit
          </Label>
          <p className="mt-0.5 text-xs text-muted-foreground">
            On: a tech adds a photo, or says why there isn&apos;t one, before a visit is completed.
            Off: the photo is optional. You can change this later in{" "}
            <Link to="/settings/business" className="underline">
              Settings, Business defaults, Finishing a visit
            </Link>
            .
          </p>
        </div>
        {/* A button with role="switch", not ui/Switch: inside a <form> Radix
            draws a hidden checkbox input beside it, which the layout checks
            (findControlsOffTheSide, the 44px rule) flag. Same look and the
            same 44px touch area as ui/Switch. */}
        <button
          type="button"
          role="switch"
          id="setup-require-completion-photo"
          aria-checked={photoChoice.value}
          data-state={photoChoice.value ? "checked" : "unchecked"}
          onClick={() => setPhoto(!photoChoice.value)}
          disabled={!linesKnown || !can("manage_settings") || m.isPending}
          className="peer relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent shadow-sm transition-colors touch:before:absolute touch:before:left-1/2 touch:before:top-1/2 touch:before:h-11 touch:before:w-11 touch:before:-translate-x-1/2 touch:before:-translate-y-1/2 touch:before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-primary data-[state=unchecked]:bg-input"
        >
          <span
            aria-hidden="true"
            data-state={photoChoice.value ? "checked" : "unchecked"}
            className="pointer-events-none block h-4 w-4 rounded-full bg-background shadow-lg ring-0 data-[state=checked]:ms-4 data-[state=unchecked]:ms-0"
          />
        </button>
      </div>
      <div className={fieldClass}>
        <Label htmlFor="setup-name">Business name</Label>
        <Input
          id="setup-name"
          value={nameVal}
          onChange={(e) => setName(e.target.value)}
          maxLength={120}
          autoComplete="organization"
        />
      </div>
      <div className={fieldClass}>
        <Label htmlFor="setup-phone">Business phone</Label>
        <Input
          id="setup-phone"
          type="tel"
          value={phoneVal}
          onChange={(e) => setPhone(e.target.value)}
          maxLength={30}
          autoComplete="tel"
        />
      </div>
      <div className={fieldClass}>
        <Label htmlFor="setup-address">Business address</Label>
        <AddressAutocomplete
          id="setup-address"
          value={addressVal}
          onChangeText={setAddress}
          onResolved={(r) => setAddress(r.address.formatted)}
          placeholder="Street, city, state and ZIP"
          maxLength={300}
          className={INVALID_FIELD}
          ariaInvalid={invalid("address") || undefined}
          ariaDescribedBy={describe("address")}
        />
        <p className="text-xs text-muted-foreground">
          Where routes start each day, unless someone has a start address of their own.
        </p>
      </div>
      <div className={fieldClass}>
        <Label htmlFor="setup-office-email">Office email</Label>
        <Input
          id="setup-office-email"
          type="email"
          value={officeEmailVal}
          onChange={(e) => setOfficeEmail(e.target.value)}
          maxLength={255}
          autoComplete="email"
          placeholder="hello@your-company.com"
          className={INVALID_FIELD}
          aria-invalid={invalid("officeEmail") || undefined}
          aria-describedby={describe("officeEmail")}
        />
        <p className="text-xs text-muted-foreground">
          Clients who reply to an invoice or a reminder reach this address. Change it any time in
          Settings, Client portal.
        </p>
      </div>
      <div className={fieldClass}>
        <Label htmlFor="setup-portal-slug">Client portal address</Label>
        {/* The prefix is a fixed part of the address and the slug is the part
            the owner types; on a narrow phone the two wrap rather than
            pushing the input off the side. */}
        <div className="flex flex-wrap items-center gap-x-1 gap-y-1.5">
          <span className="min-w-0 break-all text-sm text-muted-foreground" dir="ltr">
            {linkOrigin().replace(/^https?:\/\//, "")}/portal/
          </span>
          <Input
            id="setup-portal-slug"
            className="min-w-0 flex-1 basis-40"
            dir="ltr"
            value={portalSlugVal}
            onChange={(e) => setPortalSlugText(slugify(e.target.value).slice(0, 63))}
            maxLength={63}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="your-company"
          />
        </div>
        <p className="text-xs text-muted-foreground">
          Where clients sign in to see visits and pay invoices. Letters, numbers and hyphens.
        </p>
      </div>
      <div className={fieldClass}>
        <Label htmlFor="setup-timezone">Time zone</Label>
        <select
          id="setup-timezone"
          value={tzVal}
          onChange={(e) => setTz(e.target.value)}
          aria-describedby={tzIsGuess ? "setup-timezone-guess" : undefined}
          className="h-10 w-full rounded-md border bg-background px-3 text-sm touch:min-h-11"
        >
          {timezoneOptions(tzVal).map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
        {tzIsGuess ? (
          <p
            id="setup-timezone-guess"
            className="text-xs text-muted-foreground"
            data-setup-tz-guess
          >
            A guess until your address gives the state. Check it before you save.
          </p>
        ) : null}
      </div>
      <fieldset className={fieldClass} data-setup-workday>
        <legend className="text-sm font-medium">Your workday</legend>
        <div className="grid gap-4 pt-1.5 sm:grid-cols-2">
          <div className={fieldClass}>
            <Label htmlFor="setup-workday-start">Starts</Label>
            <Input
              id="setup-workday-start"
              type="time"
              className={INVALID_FIELD}
              aria-invalid={invalid("workday") || undefined}
              aria-describedby={describe("workday")}
              value={dayStartVal}
              onChange={(e) => setDayStart(e.target.value)}
            />
          </div>
          <div className={fieldClass}>
            <Label htmlFor="setup-workday-end">Ends</Label>
            <Input
              id="setup-workday-end"
              type="time"
              className={INVALID_FIELD}
              aria-invalid={invalid("workday") || undefined}
              aria-describedby={describe("workday")}
              value={dayEndVal}
              onChange={(e) => setDayEnd(e.target.value)}
            />
          </div>
        </div>
        {dispatchQ.isError && (
          <p className="text-xs text-destructive" role="note" data-setup-workday-unread>
            We could not read your saved hours. Type them here, or set them in Settings, Scheduling.
            Hours you leave alone are not changed.
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Arrival windows start at the start of your workday, and a day that runs past the end is
          flagged. You can change this later in Settings, Scheduling.
        </p>
      </fieldset>
      {/* Held until the stored hours are read, so the 08:00-17:00 fallback
          shown meanwhile cannot be saved over them (#797 review). */}
      {message && (
        <p
          ref={messageRef}
          id={BUSINESS_ERROR_ID}
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
          data-setup-error
        >
          {message}
        </p>
      )}
      <BusinessSaveButton
        saving={busy.saving}
        dispatch={dispatchQ}
        refreshing={busy.refreshing}
        describedBy={message ? BUSINESS_ERROR_ID : undefined}
      />
    </form>
  );
}

// ── 2. The service area and its price ──────────────────────────────────────

const MILES = [5, 10, 15, 25, 40] as const;

/** What Zones' First cleanup card reads (FirstCleanupPricingCard). */
const FIRST_CLEANUP_KEY = ["first-cleanup-pricing"];

/** For a business that runs more than one service line (#639): one row per
 *  thing to price, each saying whether it is done and where to do it. The
 *  service area, when the business has one to set, is the form below the
 *  rows, the same one a one-line business gets. */
function PricesPanel({
  step,
  parts,
  onSaved,
}: {
  step: OnboardingStep;
  parts: PricePart[];
  onSaved: () => void;
}) {
  const area = parts.find((p) => p.id === "area");
  const walks = parts.find((p) => p.id === "walks");
  const stays = parts.find((p) => p.id === "stays");
  const grooms = parts.find((p) => p.id === "grooms");
  const lessons = parts.find((p) => p.id === "lessons");
  // Parts finished on Settings, Services: none since #959, kept for a part
  // added later that is not asked here.
  const linked = parts.filter((p) => !INLINE_PARTS.includes(p.id));
  const openBesides = (id: PricePart["id"]) => parts.some((p) => p.id !== id && !p.done);
  const qc = useQueryClient();
  const { petWaste } = useServiceLines();
  // Saving the area or the walks finishes one part, not the step. Refresh the
  // parts and stay here while the others are still open; move on only once
  // the server says every part is done.
  const partSaved = async () => {
    await invalidateOnboardingStatus(qc);
    const fresh = qc.getQueryData<{ steps: OnboardingStep[] }>(ONBOARDING_STATUS_KEY);
    const now = fresh?.steps.find((s) => s.id === step.id);
    if (now?.parts?.every((p) => p.done)) onSaved();
  };
  return (
    <div className="space-y-4">
      <ul className="divide-y rounded-md border" data-setup-price-parts>
        {parts.map((part) => (
          <li
            key={part.id}
            className="flex flex-wrap items-start justify-between gap-3 p-3"
            data-setup-price-part={part.id}
          >
            <div className="flex min-w-0 flex-1 basis-60 items-start gap-2">
              {part.done ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
              ) : (
                <Circle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              )}
              <div className="min-w-0">
                <p className="text-sm font-medium">
                  {part.label}
                  <span className="sr-only">{part.done ? ", done" : ", not done"}</span>
                </p>
                <p className="text-sm text-muted-foreground">{part.description}</p>
              </div>
            </div>
            {!INLINE_PARTS.includes(part.id) && (
              <Button
                asChild
                size="sm"
                variant={part.done ? "outline" : "default"}
                className="shrink-0"
              >
                <Link to={part.to}>{part.cta}</Link>
              </Button>
            )}
          </li>
        ))}
      </ul>
      {linked.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Each button opens Settings, Services. Come back here with the setup bar at the top of the
          page.
        </p>
      )}
      {/* Walks are priced here, beside the area (#769): a button to
          Settings was a detour an owner could miss, and setup then finished
          with every walk unpriced. */}
      {walks && (
        <div className="space-y-3" data-setup-price-form="walks">
          <h3 className="text-sm font-medium">{walks.label}</h3>
          <WalkPricesForm
            done={walks.done}
            onSaved={partSaved}
            saveLabel={openBesides("walks") ? "Save walk prices" : undefined}
          />
        </div>
      )}
      {/* Extension point for the area part's own fields (first cleanup,
          schedule multipliers): they belong inside ServiceAreaPanel. */}
      {area && (
        <div className="space-y-3" data-setup-price-form="area">
          <h3 className="text-sm font-medium">{area.label}</h3>
          {petWaste ? (
            <ServiceAreaPanel
              step={{ ...step, done: area.done }}
              onSaved={partSaved}
              saveLabel={openBesides("area") ? "Save area" : undefined}
              inBar={false}
            />
          ) : (
            // Walking, sitting, grooming, training: where, with no price
            // (#958). public_quote needs a zone for every line it books.
            <ServiceAreaOnlyForm
              done={area.done}
              onSaved={partSaved}
              saveLabel={openBesides("area") ? "Save area" : undefined}
            />
          )}
        </div>
      )}
      {/* Stays, grooms and lessons, the same way (#959), after the area
          (#958): where first, then what each costs. */}
      {stays && (
        <div className="space-y-3" data-setup-price-form="stays">
          <h3 className="text-sm font-medium">{stays.label}</h3>
          <StayPricesForm
            done={stays.done}
            onSaved={partSaved}
            saveLabel={openBesides("stays") ? "Save stay prices" : undefined}
          />
        </div>
      )}
      {grooms && (
        <div className="space-y-3" data-setup-price-form="grooms">
          <h3 className="text-sm font-medium">{grooms.label}</h3>
          <GroomSetupForm
            done={grooms.done}
            onSaved={partSaved}
            saveLabel={openBesides("grooms") ? "Save grooming setup" : undefined}
          />
        </div>
      )}
      {lessons && (
        <div className="space-y-3" data-setup-price-form="lessons">
          <h3 className="text-sm font-medium">{lessons.label}</h3>
          <TrainingSetupForm
            done={lessons.done}
            onSaved={partSaved}
            saveLabel={openBesides("lessons") ? "Save lessons" : undefined}
          />
        </div>
      )}
    </div>
  );
}

/** Step 2's form id, which its Save submits from inside the sticky bar. */
const SETUP_AREA_FORM_ID = "setup-area";

/** The one toast step 2's refusals use, so it can be taken away once fixed. */
const SETUP_AREA_REFUSAL_TOAST = "setup-area-refusal";

/** What step 2 keeps on the device while it is typed (#881). */
type SetupAreaDraft = {
  name: string;
  miles: number;
  zip: string;
  /** The owner changed the ZIP: it no longer follows the business address. */
  zipEdited?: boolean;
  price: string;
  extraDog: string;
  firstCleanup: SetupFirstCleanup | null;
  firstCleanupPrice: string;
  multDraft: Partial<Record<MultiplierFrequency, string>>;
  /** null until the owner touches the starting service's name (#1030). */
  serviceName?: string | null;
};

function ServiceAreaPanel({
  step,
  onSaved,
  saveLabel = "Save and continue",
  inBar = true,
}: {
  step: OnboardingStep;
  onSaved: () => void;
  saveLabel?: string;
  /** Draw Save in the sticky bar (#771). Off where the step holds two forms. */
  inBar?: boolean;
}) {
  // Only a pet-waste business is asked for an area here (R2-47); a trainer
  // prices lessons on Settings, Services.
  const done = step.done;
  const qc = useQueryClient();
  // Done means a priced area exists. Offering the create form again on a
  // finished step reads as "you have not done this yet"; adding a second
  // area is one tap further, for the business that has one.
  const [adding, setAdding] = useState(false);
  const brandingFn = useServerFn(getOrgBranding);
  const brandingQ = useQuery({ queryKey: ["org-branding"], queryFn: () => brandingFn() });
  const createFn = useServerFn(createZone);
  const postalFn = useServerFn(geocodePostal);
  const adoptFn = useServerFn(adoptSetupAreaPrice);
  // The starting service, when it can be renamed safely (#1030).
  const starterFn = useServerFn(getSetupStarterService);
  const renameFn = useServerFn(renameSetupStarterService);
  const starterQ = useQuery({
    queryKey: ["services", "setup-starter"],
    queryFn: () => starterFn(),
  });
  const starter = starterQ.data?.starter ?? null;
  const [serviceName, setServiceName] = useState<string | null>(null);
  // The zone this form already created, so a retry after the price step
  // failed does not create a second one.
  const createdZone = useRef<string | null>(null);

  const [name, setName] = useState("Main service area");
  const [miles, setMiles] = useState<number>(15);
  const [zip, setZip] = useState("");
  // Until the owner touches it, the ZIP follows the business address (#946).
  const [zipEdited, setZipEdited] = useState(false);
  const [price, setPrice] = useState("");
  const [extraDog, setExtraDog] = useState("");

  // The first cleanup and the schedule prices (D7). Written where Zones and
  // Settings > Business defaults read them, through their own server
  // functions: the zone's initial_cleanup_cents plus first_cleanup_pricing's
  // mode, and frequency_multipliers. See lib/setup-pricing.
  const fcGetFn = useServerFn(getFirstCleanupPricing);
  const fcSetFn = useServerFn(setFirstCleanupPricing);
  const stdGetFn = useServerFn(getStandardPricing);
  const multSetFn = useServerFn(updateFrequencyMultipliers);
  const fcQ = useQuery({ queryKey: ["first-cleanup-pricing"], queryFn: () => fcGetFn() });
  const stdQ = useQuery({ queryKey: ["std-pricing"], queryFn: () => stdGetFn() });
  const fcPricing = fcQ.data?.pricing;
  // Tiers by "when was your yard last cleaned" are a Zones decision; setup
  // says so and leaves them alone.
  const tiered = fcPricing?.mode === "by_last_cleaned";
  // Starts on what the business already has (#1152): Off for a new one, the
  // same as a first visit booked from the new-client wizard. A business
  // already charging a flat first cleanup starts there. The owner can change it.
  const [firstCleanup, setFirstCleanup] = useState<SetupFirstCleanup | null>(null);
  const firstCleanupVal: SetupFirstCleanup | null =
    firstCleanup ?? setupFirstCleanupStart(fcPricing);
  const [firstCleanupPrice, setFirstCleanupPrice] = useState("");
  const [multDraft, setMultDraft] = useState<Partial<Record<MultiplierFrequency, string>>>({});
  const storedMults = stdQ.data?.frequencyMultipliers;
  const multValue = (f: MultiplierFrequency) =>
    multDraft[f] ?? formatMultiplier(storedMultiplier(storedMults, f));
  const pricesLoaded = !!fcQ.data && !!stdQ.data;
  // A price read that FAILED used to leave Save disabled with nothing on
  // screen to say why (#881). It now says so, with a way to ask again.
  const pricesFailed = !pricesLoaded && (fcQ.isError || stdQ.isError);

  // The last failed SERVER save's sentence, kept beside Save until the next
  // try. A toast alone is four seconds at the top of the screen (#881).
  const [failure, setFailure] = useState<string | null>(null);
  // Refused presses. What the form still needs is shown from the first one
  // on and read live after that (serviceAreaStepProblem, as step 1 does since
  // #942), so picking Off takes the first-cleanup refusal away as it is fixed.
  const [pressed, setPressed] = useState(0);
  // Brought to the middle of the screen when it appears, and on each refused
  // press: it sits at the end of the form, which on a phone is under the
  // sticky bar Save is drawn in, so "in view" alone would leave it covered.
  const failureRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (pressed > 0) failureRef.current?.scrollIntoView({ block: "center" });
  }, [pressed]);
  useEffect(() => {
    if (failure) failureRef.current?.scrollIntoView({ block: "center" });
  }, [failure]);

  // Kept on the device as it is typed (#881): the price an owner typed was
  // gone after a reload, which read as "the price field clears". Same
  // mechanism as step 1's draft; cleared once the area is saved.
  const draft = useFormDraft<SetupAreaDraft>({
    form: "setup-area",
    value: {
      name,
      miles,
      zip,
      zipEdited,
      price,
      extraDog,
      firstCleanup,
      firstCleanupPrice,
      multDraft,
      serviceName,
    },
    restore: (d) => {
      if (!d || typeof d !== "object") return false;
      if (typeof d.name === "string") setName(d.name);
      if (typeof d.miles === "number" && (MILES as readonly number[]).includes(d.miles))
        setMiles(d.miles);
      if (typeof d.zip === "string") setZip(d.zip);
      if (typeof d.zipEdited === "boolean") setZipEdited(d.zipEdited);
      else if (typeof d.zip === "string" && d.zip !== "") setZipEdited(true);
      if (typeof d.price === "string") setPrice(d.price);
      if (typeof d.extraDog === "string") setExtraDog(d.extraDog);
      if (d.firstCleanup === "off" || d.firstCleanup === "flat") setFirstCleanup(d.firstCleanup);
      if (typeof d.firstCleanupPrice === "string") setFirstCleanupPrice(d.firstCleanupPrice);
      if (d.multDraft && typeof d.multDraft === "object") setMultDraft(d.multDraft);
      if (typeof d.serviceName === "string") setServiceName(d.serviceName);
    },
    reset: () => {
      setName("Main service area");
      setMiles(15);
      setZip("");
      setZipEdited(false);
      setPrice("");
      setExtraDog("");
      setFirstCleanup(null);
      setFirstCleanupPrice("");
      setMultDraft({});
      setServiceName(null);
    },
  });

  const b = brandingQ.data;
  const pinned = b?.latitude != null && b?.longitude != null;
  const pin = pinned ? { lat: Number(b!.latitude), lng: Number(b!.longitude) } : null;
  const businessZip = zipFromAddress(b?.contact_address);
  const zipVal = setupAreaZipValue({
    typed: zip,
    edited: zipEdited,
    businessAddress: b?.contact_address,
  });

  const m = useMutation(
    stepSave({
      qc,
      save: async () => {
        const cents = (v: string) => Math.round(parseFloat(v) * 100);
        const basePriceCents = cents(price);
        const perDogAddlCents = extraDog.trim() ? cents(extraDog) : 0;
        // The name first: a name already taken is refused before anything
        // else is written. Left empty or unchanged, nothing is renamed.
        const newName = serviceName?.trim();
        if (starter && newName && newName !== starter.name) {
          await renameFn({ data: { serviceId: starter.id, name: newName } });
        }
        // The first cleanup and the schedule prices (D7) first: they are
        // idempotent, so a failure here leaves nothing half-made, and the
        // area (which finishes the step) is saved after them.
        const mults = setupMultipliers(storedMults, multDraft);
        if (!mults) throw new Error("Each schedule needs a number between 0.1 and 10.");
        await multSetFn({ data: mults });
        let initialCleanupCents: number | undefined;
        if (!tiered && fcPricing && firstCleanupVal) {
          const fc = setupFirstCleanupCents(firstCleanupVal, firstCleanupPrice);
          if (fc == null) throw new Error("Enter what a first cleanup costs, or choose Off.");
          initialCleanupCents = fc;
          const next = firstCleanupPricingFromSetup(fcPricing, firstCleanupVal);
          if (next) await fcSetFn({ data: next });
        }
        // The same price is the default service's price, where that is still
        // blank (#766). Asked BEFORE the zone exists (#860 review): the zone
        // gets a price of its own only when the price typed here differs from
        // the standard price that results, so a first area normally follows
        // Settings → Services rather than overriding it with a copy.
        const adopted = await adoptFn({ data: { basePriceCents, perDogAddlCents } });
        const zoneOverride = setupZoneOverride(
          { basePriceCents, perDogAddlCents },
          { baseCents: adopted.standardBaseCents, perDogCents: adopted.standardPerDogCents },
        );
        if (!createdZone.current) {
          // The ZIP field's middle, or the business's own pin when the ZIP
          // is the business's own (#946).
          const center = await setupAreaCenter({
            zip: zipVal,
            businessAddress: b?.contact_address,
            pin,
            geocode: async (postalCode) => {
              const r = await postalFn({ data: { postalCode } });
              return r.point ? { lat: r.point.latitude, lng: r.point.longitude } : null;
            },
          });
          const zone = await createFn({
            data: {
              name: name.trim(),
              geoMatchMode: "radius",
              // List the ZIPs the circle holds, as "Fill ZIPs from the area" on
              // Zones does. Without them the signup page and the lead form,
              // which match by ZIP alone, could not quote the area setup made
              // (onboarding audit 2026-11-09, D1).
              fillZipsFromShape: true,
              centerLatitude: center.lat,
              centerLongitude: center.lng,
              radiusMeters: Math.round(miles * 1609.344),
              ...zoneOverride,
              // The zone's own first-cleanup price, which Zones' "flat" mode
              // reads (D7). Off is an explicit $0.
              initialCleanupCents,
            },
          });
          createdZone.current = zone.id;
        }
      },
      // Zones, Settings > Business > Standard pricing and Price by schedule,
      // Settings > Services, and Zones' First cleanup card.
      refresh: [["zones"], ["zone-coverage"], ["std-pricing"], ["services"], FIRST_CLEANUP_KEY],
      saved: () => {
        draft.clear();
        createdZone.current = null;
        setMultDraft({});
        setServiceName(null);
        setFailure(null);
        setPressed(0);
        toast.success("Service area saved");
      },
      onFailed: setFailure,
      onSaved,
    }),
  );

  const priceOk = parseFloat(price) > 0;
  const priceCents = priceOk ? Math.round(parseFloat(price) * 100) : null;
  const money = (c: number) => `$${(c / 100).toFixed(2)}`;

  // What the form still needs (null when it can save), and the sentence
  // beside Save: that, once a press has been refused, else the server's.
  const problem = serviceAreaStepProblem({
    price,
    zip: zipVal,
    pin,
    tiered,
    firstCleanup: firstCleanupVal,
    firstCleanupPrice,
    schedulesOk: !!setupMultipliers(storedMults, multDraft),
  });
  const shownProblem = pressed > 0 ? problem : null;
  const message = shownProblem?.message ?? failure;

  // The refusal's toast is the same sentence as the alert, so it goes when
  // the alert does: once the thing it named is fixed, or something else is
  // now what is missing (#946 follow-up). One stable id, so a second press
  // replaces it rather than stacking. A failed SERVER save is toasted by
  // stepSave with no id, and is not touched here.
  const toastedProblem = useRef<string | null>(null);
  const problemMessage = problem?.message ?? null;
  useEffect(() => {
    if (toastedProblem.current && toastedProblem.current !== problemMessage) {
      toast.dismiss(SETUP_AREA_REFUSAL_TOAST);
      toastedProblem.current = null;
    }
  }, [problemMessage]);
  useEffect(
    () => () => {
      if (toastedProblem.current) toast.dismiss(SETUP_AREA_REFUSAL_TOAST);
    },
    [],
  );

  if (done && !adding) {
    return (
      <div className="space-y-3">
        <p className="text-sm">
          New clients in your area are quoted its price. Prices and areas can be changed on{" "}
          <Link to="/zones" className="underline">
            Zones
          </Link>
          .
        </p>
        {fcPricing && (
          <p className="text-sm text-muted-foreground" data-setup-first-cleanup-summary>
            First cleanup: {FIRST_CLEANUP_MODE_LABEL[fcPricing.mode]}. Every 2 weeks: x
            {formatMultiplier(storedMultiplier(storedMults, "biweekly"))} of a weekly visit, on{" "}
            <Link to="/settings/business" className="underline">
              Business defaults
            </Link>
            .
          </p>
        )}
        <Button type="button" variant="outline" onClick={() => setAdding(true)}>
          Add another area
        </Button>
      </div>
    );
  }

  const saveButton = (
    <Button
      type="submit"
      form={SETUP_AREA_FORM_ID}
      disabled={m.isPending || !pricesLoaded}
      data-setup-action="save"
    >
      {m.isPending ? "Saving…" : pricesLoaded ? saveLabel : "Loading your prices…"}
    </Button>
  );

  return (
    <form
      id={SETUP_AREA_FORM_ID}
      className="space-y-4"
      data-setup-area-form
      onSubmit={(e) => {
        e.preventDefault();
        if (m.isPending) return;
        // Every refusal is said twice: a toast, and beside Save where it stays
        // until it is fixed (#881, read live as step 1 does since #942).
        if (problem) {
          setFailure(null);
          setPressed((n) => n + 1);
          toast.error(problem.message, { id: SETUP_AREA_REFUSAL_TOAST });
          toastedProblem.current = problem.message;
          return;
        }
        setFailure(null);
        m.mutate();
      }}
    >
      {draft.restored && <DraftRestoredNotice onDiscard={draft.discard} />}
      <div className={fieldClass}>
        <Label htmlFor="setup-zone-name">Area name</Label>
        <Input
          id="setup-zone-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={120}
        />
      </div>
      <div className={fieldClass} data-setup-area-zip>
        <Label htmlFor="setup-zone-zip">ZIP code at the middle of your area</Label>
        <Input
          id="setup-zone-zip"
          className="max-w-40"
          inputMode="numeric"
          value={zipVal}
          onChange={(e) => {
            setZipEdited(true);
            setZip(e.target.value);
          }}
          maxLength={10}
          autoComplete="postal-code"
          aria-describedby="setup-zone-zip-hint"
        />
        <p id="setup-zone-zip-hint" className="text-xs text-muted-foreground">
          {pinned && (!zip5(zipVal) || zip5(zipVal) === businessZip) ? (
            <>
              Centered on your business address,{" "}
              <bdi className="break-words">{b?.contact_address}</bdi>. Change the ZIP to center it
              somewhere else.
            </>
          ) : businessZip && zip5(zipVal) === businessZip ? (
            "From your business address. Change it to center the area somewhere else."
          ) : (
            "The area is a circle around this ZIP. The ZIPs inside it are listed for you."
          )}
        </p>
      </div>
      <fieldset className={fieldClass}>
        <legend className="text-sm font-medium">How far you drive</legend>
        <div className="flex flex-wrap gap-2 pt-1.5">
          {MILES.map((n) => (
            <Button
              key={n}
              type="button"
              size="sm"
              variant={miles === n ? "default" : "outline"}
              aria-pressed={miles === n}
              onClick={() => setMiles(n)}
            >
              {n} miles
            </Button>
          ))}
        </div>
      </fieldset>
      {starter && (
        <div className={fieldClass} data-setup-service-name>
          <Label htmlFor="setup-service-name">Name of your starting service (optional)</Label>
          <Input
            id="setup-service-name"
            value={serviceName ?? starter.name}
            onChange={(e) => setServiceName(e.target.value)}
            maxLength={SERVICE_NAME_MAX}
            aria-describedby="setup-service-name-hint"
          />
          <p id="setup-service-name-hint" className="text-xs text-muted-foreground">
            Used for your pet waste service. Leave it empty to keep “
            <bdi className="break-words">{starter.name}</bdi>”.
          </p>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className={fieldClass}>
          <Label htmlFor="setup-zone-price">Price per visit ($)</Label>
          <Input
            id="setup-zone-price"
            type="number"
            inputMode="decimal"
            min="0"
            step="0.01"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
          />
        </div>
        <div className={fieldClass}>
          <Label htmlFor="setup-zone-dog">Each extra dog ($, optional)</Label>
          <Input
            id="setup-zone-dog"
            type="number"
            inputMode="decimal"
            min="0"
            step="0.01"
            value={extraDog}
            onChange={(e) => setExtraDog(e.target.value)}
          />
        </div>
      </div>
      <p className="text-xs text-muted-foreground" data-setup-service-note>
        {starter
          ? "To add more services, go to"
          : `Your pet waste service starts out as “${PET_WASTE_SERVICE_NAME}”. To add or name services, go to`}{" "}
        <Link to="/settings/services" className="text-primary underline">
          Settings &rsaquo; Services
        </Link>
        . What you type here is kept on this device.
      </p>
      <SetupFirstCleanupChoice
        tiered={tiered}
        value={firstCleanupVal}
        onChange={setFirstCleanup}
        price={firstCleanupPrice}
        onPriceChange={setFirstCleanupPrice}
        loading={!pricesLoaded && !pricesFailed}
      />
      <fieldset className={fieldClass} data-setup-schedule-prices>
        <legend className="text-sm font-medium">Price by schedule</legend>
        <p className="text-xs text-muted-foreground">
          Each number is what one visit on that schedule costs, counted in weekly visits. Twice
          weekly and monthly are on Business defaults.
        </p>
        <div className="space-y-2 pt-1.5">
          {SETUP_MULTIPLIER_FREQUENCIES.map((f) => {
            const raw = multValue(f);
            const n = Number(raw);
            const ok = raw.trim() !== "" && Number.isFinite(n) && n >= 0.1 && n <= 10;
            return (
              <div key={f} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <Label htmlFor={`setup-mult-${f}`} className="min-w-0 flex-1 basis-32 text-sm">
                  {f === "weekly" ? "Weekly" : "Every 2 weeks"}
                </Label>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-sm text-muted-foreground">x</span>
                  <Input
                    id={`setup-mult-${f}`}
                    type="number"
                    inputMode="decimal"
                    min="0.1"
                    max="10"
                    step="0.05"
                    className="w-24"
                    aria-invalid={!ok}
                    value={raw}
                    onChange={(e) => setMultDraft((d) => ({ ...d, [f]: e.target.value }))}
                  />
                  <span className="w-28 text-xs text-muted-foreground">
                    {!ok
                      ? "Between 0.1 and 10"
                      : priceCents != null
                        ? `${money(Math.round(priceCents * n))} a visit`
                        : null}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </fieldset>
      <p className="text-xs text-muted-foreground">
        You can draw more areas with their own prices on{" "}
        <Link to="/zones" className="underline">
          Zones
        </Link>{" "}
        later.
      </p>
      {pricesFailed && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm"
          data-setup-prices-failed
        >
          <p className="min-w-0 flex-1 basis-60">
            Your current prices didn't load, so this can't be saved yet.
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              void fcQ.refetch();
              void stdQ.refetch();
            }}
          >
            Try again
          </Button>
        </div>
      )}
      {message && (
        <p
          ref={failureRef}
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
          data-setup-error
        >
          {message}
        </p>
      )}
      {inBar ? <SetupStepPrimary>{saveButton}</SetupStepPrimary> : saveButton}
    </form>
  );
}

// ── 3. The first client ────────────────────────────────────────────────────

function ClientsPanel({ step }: { step: OnboardingStep }) {
  const { role } = useMyRole();
  const canImport = !!step.alt && role !== null && ["owner", "office_manager"].includes(role);
  return (
    <div className="space-y-3">
      <p className="text-sm">
        The new-client form takes their address, dogs and plan, and quotes the price from your
        service area. When you save, come back here with the setup bar at the top of the page.
        Saving the client emails them nothing. When they have an email address, the form's last step
        shows "Email them a welcome", and nothing is sent unless you tick it. You can send it later
        from the client's page.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button asChild data-setup-action="add-client">
          <Link to="/clients/new">{step.cta}</Link>
        </Button>
        {canImport && step.alt && (
          <Button asChild variant="outline">
            <Link to={step.alt.to}>{step.alt.cta}</Link>
          </Button>
        )}
      </div>
    </div>
  );
}

// ── 4. Who runs the route ──────────────────────────────────────────────────

function StaffPanel({ onSaved }: { onSaved: () => void }) {
  const qc = useQueryClient();
  const { staff: me } = useMyProfile();
  const listFn = useServerFn(listStaffAddresses);
  const routingFn = useServerFn(setStaffRouting);
  const inviteFn = useServerFn(createOrgInvite);
  const staffQ = useQuery({ queryKey: ["staff-addresses"], queryFn: () => listFn() });
  const [email, setEmail] = useState("");

  const mine = (staffQ.data?.staff ?? []).find((s: any) => s.id === me?.id) as
    { id: string; is_field_tech: boolean | null } | undefined;
  const iRunRoutes = !!mine?.is_field_tech;

  const selfMut = useMutation(
    stepSave({
      qc,
      save: () => routingFn({ data: { staffId: me!.id, isFieldTech: true } }),
      // Settings > Users reads both of the first two.
      refresh: [ONBOARDING_STATUS_KEY, ["staff-addresses"], ["org-users"], ["staff"]],
      saved: "You're on the schedule",
      onSaved,
    }),
  );

  const inviteMut = useMutation(
    stepSave({
      qc,
      save: () => inviteFn({ data: { email: email.trim(), role: "tech" } }),
      refresh: [ONBOARDING_STATUS_KEY, ["org-invites"]],
      // The Team page's honest wording (#568): "sent" only when the provider
      // accepted it, otherwise "not sent" and the link to send by hand (#612).
      saved: (r) => {
        const to = email.trim();
        if (r.emailSent) toast.success(`Invite sent to ${to}`);
        else toastNotSent("Invite", to, r.link);
        setEmail("");
      },
      onSaved,
    }),
  );
  const fireInvite = useSingleFlight(inviteMut.mutate);

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <p className="text-sm font-medium">I run the route myself</p>
        <p className="text-xs text-muted-foreground">
          Most businesses start this way. You get a lane on the schedule and your visits show up in
          My Day.
        </p>
        <Button
          type="button"
          variant={iRunRoutes ? "outline" : "default"}
          disabled={!me?.id || iRunRoutes || selfMut.isPending}
          onClick={() => selfMut.mutate()}
          data-setup-action="self"
        >
          {iRunRoutes ? "You run routes" : selfMut.isPending ? "Saving…" : "That's me"}
        </Button>
      </div>
      <form
        className="space-y-2 border-t pt-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (email.trim()) fireInvite();
        }}
      >
        <Label htmlFor="setup-invite">Or invite a tech</Label>
        <div className="flex flex-wrap items-start gap-2">
          <Input
            id="setup-invite"
            type="email"
            className="min-w-0 flex-1 basis-56"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="tech@example.com"
            autoComplete="email"
          />
          <Button type="submit" variant="outline" disabled={!email.trim() || inviteMut.isPending}>
            {inviteMut.isPending ? "Sending…" : "Send invite"}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          They get an email and join as a tech when they sign up. More people and roles are in{" "}
          <Link to="/settings/users" className="underline">
            Users &amp; roles
          </Link>
          .
        </p>
      </form>
    </div>
  );
}

// ── 5. Where the day ends ──────────────────────────────────────────────────
//
// Same step, same id, two questions. The route planner ends a tech's day at
// their own end point, else at the business's dump site. A pet-waste business
// is asked for the dump site; one that does not run pet waste has none, so it
// is asked where the day ends (DayEndPanel), and the answer is saved as each
// route-runner's end point. getOnboardingStatus words the step's title from
// the same column.

//
// #768: a business that scoops AND walks (dayEndQuestion "both") gets the
// day-end question, with the dump site offered underneath as the pet-waste
// half. It used to get the dump site alone, worded for a crew that unloads,
// because `petWaste` was true.

function EndOfDayPanel({ done, onSaved }: { done: boolean; onSaved: () => void }) {
  const { lines, known } = useServiceLines();
  const [dumpOpen, setDumpOpen] = useState(false);
  if (!known) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const asks = dayEndQuestion(lines);
  if (asks === "dump_site") return <DumpSitePanel done={done} onSaved={onSaved} />;
  if (asks === "day_end") return <DayEndPanel done={done} onSaved={onSaved} />;
  return (
    <div className="space-y-5">
      <DayEndPanel done={done} onSaved={onSaved} />
      <div className="space-y-3 border-t pt-4" data-setup-pet-waste-day-end>
        <p className="text-sm font-medium">For your pet waste routes</p>
        {dumpOpen ? (
          <DumpSitePanel done={false} onSaved={onSaved} />
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              If your pet waste routes unload at a landfill or transfer station, add it and those
              routes can end there.
            </p>
            <Button type="button" variant="outline" onClick={() => setDumpOpen(true)}>
              Add dump site
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function DumpSitePanel({ done, onSaved }: { done: boolean; onSaved: () => void }) {
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const saveFn = useServerFn(upsertFacility);
  const brandingFn = useServerFn(getOrgBranding);
  const brandingQ = useQuery({ queryKey: ["org-branding"], queryFn: () => brandingFn() });
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");

  const m = useMutation(
    stepSave({
      qc,
      save: () => saveFn({ data: { name: name.trim() || "Dump site", address: address.trim() } }),
      // The key the Waste log and Settings > Business > Dump sites read. This
      // said "facilities", a key nothing reads, so those lists kept showing
      // no dump site until something else refreshed them.
      refresh: [["waste-facilities"]],
      saved: "Dump site saved",
      onSaved,
    }),
  );

  const start = brandingQ.data?.contact_address;
  const businessAddress = businessAddressForDumpSite(start);

  if (done && !adding) {
    return (
      <div className="space-y-3">
        <p className="text-sm">
          Routes end at your dump site, or wherever a tech's own end point is. Sites are listed on{" "}
          <Link to="/waste-log" className="underline">
            Waste log
          </Link>
          .
        </p>
        <Button type="button" variant="outline" onClick={() => setAdding(true)}>
          Add another dump site
        </Button>
      </div>
    );
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!address.trim()) {
          toast.error("Add the dump site's address.");
          return;
        }
        m.mutate();
      }}
    >
      <p className="text-sm">
        {start ? (
          <>
            Routes start at <bdi className="font-medium">{start}</bdi>.
          </>
        ) : (
          "Routes start at your business address once you add it in step 1."
        )}
      </p>
      <div className={fieldClass}>
        <Label htmlFor="setup-dump-name">Dump site name</Label>
        <Input
          id="setup-dump-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="County transfer station"
          maxLength={200}
        />
      </div>
      <div className={fieldClass}>
        <Label htmlFor="setup-dump-address">Dump site address</Label>
        <AddressAutocomplete
          id="setup-dump-address"
          value={address}
          onChangeText={setAddress}
          onResolved={(r) => setAddress(r.address.formatted)}
          placeholder="Landfill or transfer station address"
          maxLength={300}
        />
        {businessAddress && (
          <Button
            type="button"
            variant="link"
            className="h-auto p-0 text-xs"
            data-setup-action="dump-site-use-business-address"
            onClick={() => setAddress(businessAddress)}
          >
            Use my business address
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        If the day ends somewhere else, like home, set a start and end per person in{" "}
        <Link to="/settings/users" className="underline">
          Users &amp; roles
        </Link>
        .
      </p>
      <Button type="submit" disabled={m.isPending} data-setup-action="save">
        {m.isPending ? "Saving…" : "Save and continue"}
      </Button>
    </form>
  );
}

// ── 6. Payouts ─────────────────────────────────────────────────────────────

/** #970: offered only to an owner holding Managed texting. The filing is
 *  long and asks for the EIN letter, so it is done on its own page rather
 *  than squeezed in here; this says what it is and opens it. */
function TextingPanel({ done }: { done: boolean }) {
  return (
    <div className="space-y-3">
      <p className="text-sm">
        {done
          ? "Your texting details are filed. Settings, Texting shows where the review stands."
          : "Carriers register your number in your business's legal name, so they ask for it exactly as it is on your EIN letter, plus your website's Privacy Policy and Terms pages. Your business details and your name are filled in for you."}
      </p>
      <Button asChild variant={done ? "outline" : "default"} data-setup-action="texting">
        <Link to="/settings/sms">{done ? "Open Texting" : "Set up texting"}</Link>
      </Button>
    </div>
  );
}

function PayoutsPanel() {
  const statusFn = useServerFn(getStripeConnectStatus);
  const q = useQuery({
    queryKey: ["stripe-connect-status"],
    queryFn: () => statusFn(),
    retry: false,
  });
  const s = q.data;
  return (
    <div className="space-y-3">
      {s && !s.emailVerified ? (
        <div className="space-y-2">
          <p className="text-sm">{SETUP_VERIFY_EMAIL_FIRST}</p>
          <ResendVerificationButton label="Send verification email" variant="default" />
        </div>
      ) : s?.connected && !s.chargesEnabled ? (
        <p className="text-sm">
          Stripe has your account and is still checking it. The Payments page shows what it needs.
        </p>
      ) : (
        <p className="text-sm">
          Stripe asks for your bank account and a few details about the business. It takes about
          five minutes, and it all happens inside {APP_NAME}.
        </p>
      )}
      <Button
        asChild
        variant={s && !s.emailVerified ? "outline" : "default"}
        data-setup-action="payouts"
      >
        <Link to="/payments">Set up payouts</Link>
      </Button>
    </div>
  );
}
