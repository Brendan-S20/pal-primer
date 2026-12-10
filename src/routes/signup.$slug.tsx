import { createFileRoute, notFound, ScriptOnce } from "@tanstack/react-router";
import { HOST_CONSENT_BUFFER_SCRIPT } from "@/lib/use-host-sms-consent";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { TenantSignupShell } from "@/components/marketing/TenantSignupShell";
import { Mail, MapPin, Phone } from "lucide-react";
import { getPublicSignupForm } from "@/lib/signup.functions";
import { formCopy } from "@/lib/new-customer-form";
import {
  bookingIntro,
  bookingLine,
  bookingPageLines,
  bookingServicesLine,
} from "@/lib/booking-copy";
import { quotedPublicService } from "@/lib/public-services";
import type { ServiceLine } from "@/lib/service-lines";
import { bookingPageHead, telHref, unavailablePageHead } from "@/lib/booking-page";
import { appOrigin } from "@/lib/app-origin";
import { formatPhone } from "@/lib/format";
import { customerTitle } from "@/lib/page-title";
import { SIGNUP_FORM_STALE_MS, SignupFlow } from "@/components/signup/SignupFlow";
import { directoryBookingSearch } from "@/lib/directory";

// A business's one public form: price the yard, then start service or ask for
// a quote. /lead/{slug}, the hosted lead form that used to be a second page
// for the same visitor, forwards here with its query string intact.
//
// The quote / details / payment / quote-request machine itself lives in
// components/signup/SignupFlow.tsx, because canvassing walk mode runs the same
// flow at a prospect's front door. This route owns what is PUBLIC about it:
// the slug lookup, the tenant branding shell, the owner's headline, and the
// unbranded loading and unavailable states.
//
// The search params are passed through untouched (zone, ref, utm_*, embed and
// whatever a tenant's site appends) so a redirect from the old address, or a
// link the tenant built, keeps everything it carried.
//
// Four of them are read (#630, step 7), and only as the directory's hand-off
// (/d/{slug}/book) writes them: `ref` naming the directory, `service` (an id
// this business lists), `zip`, and `book=1`. A visitor from the directory
// starts on that service and ZIP, and without `book=1` gets the quote request
// and no card, whatever this link would otherwise sell. A visit without the
// directory's ref is the page it always was.

export const Route = createFileRoute("/signup/$slug")({
  validateSearch: (s: Record<string, unknown>) => s,
  // The business, looked up on the SERVER (#524), so the HTML a link
  // unfurler or a crawler fetches already names it: the title, the preview
  // tags, the headline and step 1 of the form. Before this the server sent
  // "Get a quote" over HoundStack's own preview tags and a blank page, and
  // the form appeared only after a client-side lookup (4.9 s at 390 px).
  //
  // The page's query starts from this answer (`initialData` below), so the
  // server and the browser render the same thing and there is nothing to
  // mismatch on hydration.
  //
  // Three answers, kept apart on purpose:
  //   - a business: render it.
  //   - no business on this address (the lookup returned null): notFound(),
  //     which the router serves as HTTP 404 with the unbranded "This page
  //     isn't available" below. A wrong or renamed slug used to answer 200.
  //   - the lookup FAILED (an outage, or the viewport sweeps, whose dev
  //     server has no database behind it): `form: null`, and the browser asks
  //     again. A failure is not a 404: a link that works must not be
  //     reported as gone because a lookup timed out once.
  loader: async ({ params }) => {
    let form: SignupForm | null;
    try {
      form = await getPublicSignupForm({ data: { slug: params.slug } });
    } catch {
      return { form: null as SignupForm | null };
    }
    if (!form) throw notFound();
    return { form };
  },
  // Every branch overrides the root's HoundStack tags: the business's own
  // when it is known, neutral ones when the lookup failed, and the
  // unavailable page's for a 404 (the loader threw, so there is no data).
  head: ({ loaderData, params }) => {
    if (!loaderData) return unavailablePageHead(appOrigin());
    const org = loaderData.form;
    return bookingPageHead({
      title: customerTitle(org?.name, "Get a quote"),
      name: org?.name ?? null,
      logoUrl: org?.logoUrl ?? null,
      slug: org?.resolvedSlug ?? params.slug,
      lines: org ? bookingPageLines((org.services ?? []).map((s) => s.service_line), org.lines) : [],
      origin: appOrigin(),
    });
  },
  component: SignupRoute,
  notFoundComponent: SignupPageUnavailable,
});

type SignupForm = NonNullable<Awaited<ReturnType<typeof getPublicSignupForm>>>;

/** Inside an iframe on the business's own website (the embed code in
 *  Settings, or an old lead-form embed that now lands here), the page drops
 *  its own header: the business's site is already wearing their name. */
function useEmbedded(flag: unknown): boolean {
  const asked = flag === 1 || flag === "1" || flag === true || flag === "true";
  const [framed, setFramed] = useState(false);
  useEffect(() => {
    try {
      setFramed(window.self !== window.top);
    } catch {
      // A cross-origin parent throws on window.top access in some browsers,
      // which itself means we are framed.
      setFramed(true);
    }
  }, []);
  return asked || framed;
}

function SignupRoute() {
  return (
    <>
      <ScriptOnce>{HOST_CONSENT_BUFFER_SCRIPT}</ScriptOnce>
      <SignupPage />
    </>
  );
}

function SignupPage() {
  const { slug } = Route.useParams();
  const search = Route.useSearch();
  const { form: loaded } = Route.useLoaderData();
  const embedded = useEmbedded(search.embed);
  const getForm = useServerFn(getPublicSignupForm);
  // The line the form is speaking for, as it tells us (#560), so the words
  // under the headline follow the service picked. Null until it does: the
  // first render works it out the way the form will.
  const [pickedLine, setPickedLine] = useState<ServiceLine | null>(null);

  // Starts from the loader's answer, so the server's HTML is the form, not
  // "Loading…". When the loader's lookup failed this fetches as it always
  // did. SignupFlow reads the same key and gets this entry.
  const formQ = useQuery({
    queryKey: ["signup-form", slug],
    queryFn: () => getForm({ data: { slug } }),
    initialData: loaded ?? undefined,
    // Not refetched the moment it hydrates: the server answered it a
    // moment ago, and the same lookup again is a second Stripe readiness
    // check for nothing.
    staleTime: SIGNUP_FORM_STALE_MS,
    retry: false,
  });

  // Before the lookup resolves there is no tenant to be branded as, so these
  // two states carry no branding at all rather than borrowing ours. The
  // unavailable state in particular used to sit under a HoundStack header:
  // the one page a prospect reaches when a tenant's link is wrong, wearing the
  // name of a company they have never heard of.
  if (formQ.isLoading) {
    return (
      <TenantSignupShell orgName={null} compact={embedded}>
        <div className="mx-auto max-w-2xl px-4 py-24 text-center text-muted-foreground sm:px-6">
          Loading…
        </div>
      </TenantSignupShell>
    );
  }

  // A failed refetch (a return to the tab after five minutes, offline) keeps
  // the form it already has, and what was typed in it. A lookup that failed
  // with nothing to show says it didn't load, not that the link is wrong
  // (#1401): the link may be fine and the connection not.
  if (formQ.isError && !formQ.data) return <LoadFailed compact={embedded} />;
  if (!formQ.data) return <Unavailable compact={embedded} />;

  const org = formQ.data;
  const fromDirectory = directoryBookingSearch(search as Record<string, unknown>);
  const copy = formCopy(org.form, org.instantStart && !fromDirectory.quoteOnly);
  const servicesLine = bookingServicesLine((org.services ?? []).map((s) => s.service_line));
  const services = org.services ?? [];
  const line = pickedLine ?? bookingLine(services, quotedPublicService(services, ""), org.lines);
  // An owner's own words about a yard are not said over a sit, a walk, a
  // groom or a lesson (#560).
  const intro = bookingIntro(copy.intro, line);

  return (
    <TenantSignupShell
      orgName={org.name}
      logoUrl={org.logoUrl}
      brandColor={org.brandColor}
      compact={embedded}
    >
      <section
        className={
          embedded
            ? "mx-auto max-w-6xl px-4 pt-6 pb-10 sm:px-6"
            : "mx-auto max-w-6xl px-4 pt-10 pb-24 sm:px-6 sm:pt-16"
        }
      >
        <div className="mb-8">
          {/* The shell's header already names the business; only the
              embedded form, which has no header, says it here (QA row 42:
              the name was printed twice). */}
          {/* With no header, the embed shows the business's own logo here
              when it has one; never a stand-in when it does not. */}
          {embedded && (
            <div className="mb-3 flex min-w-0 items-center gap-3">
              {org.logoUrl ? (
                <img
                  src={org.logoUrl}
                  alt=""
                  className="h-10 max-w-[160px] shrink-0 object-contain"
                  data-embed-logo
                />
              ) : null}
              <div className="min-w-0 break-words text-sm text-muted-foreground">{org.name}</div>
            </div>
          )}
          {/* What the business does, in plain words, before the headline
              (#560): "Get an instant quote" alone does not say for what. */}
          {servicesLine && (
            <p className="mb-1 text-sm font-medium text-muted-foreground" data-booking-services>
              {servicesLine}
            </p>
          )}
          <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl">
            {copy.headline}
          </h1>
          <p className="mt-2 break-words text-muted-foreground" data-booking-intro>
            {intro}
          </p>
          <BusinessFacts contact={org.contact} serviceArea={org.serviceArea} />
        </div>

        <SignupFlow
          slug={slug}
          variant="page"
          onLineChange={setPickedLine}
          prefill={fromDirectory.zip ? { postal_code: fromDirectory.zip } : undefined}
          initialServiceId={fromDirectory.serviceId}
          fromDirectory={fromDirectory.fromDirectory}
          quoteOnly={fromDirectory.quoteOnly}
          embedded={embedded}
        />
      </section>
    </TenantSignupShell>
  );
}

/** Who the business is and where it works, before the first question (#526):
 *  its phone (tap to call), its email, and the ZIPs its zones list. Each
 *  hides when the owner has not set it, so a business with none of them
 *  shows exactly the headline it always did. Nothing private: the summary is
 *  built from ZIPs alone (lib/booking-page.ts), never a zone's name or price.
 *
 *  A wrapping row, not a list of fixed widths: a long email address breaks
 *  inside its own item (`break-all`) rather than widening the page at 360 px. */
function BusinessFacts({
  contact,
  serviceArea,
}: {
  contact: { phone: string | null; email: string | null };
  serviceArea: string | null;
}) {
  const tel = telHref(contact.phone);
  if (!tel && !contact.email && !serviceArea) return null;
  return (
    <ul className="mt-4 flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
      {serviceArea ? (
        <li className="flex min-w-0 items-center gap-1.5">
          <MapPin className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{serviceArea}</span>
        </li>
      ) : null}
      {tel && contact.phone ? (
        <li className="min-w-0">
          <a
            href={tel}
            className="inline-flex min-w-0 items-center gap-1.5 hover:text-foreground touch:min-h-11"
          >
            <Phone className="h-4 w-4 shrink-0" aria-hidden="true" />
            {/* Stored as dialled (17343017232), shown as people write it. */}
            <span dir="ltr">{formatPhone(contact.phone)}</span>
          </a>
        </li>
      ) : null}
      {contact.email ? (
        <li className="min-w-0">
          <a
            href={`mailto:${contact.email}`}
            className="inline-flex min-w-0 items-center gap-1.5 hover:text-foreground touch:min-h-11"
          >
            <Mail className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-all">{contact.email}</span>
          </a>
        </li>
      ) : null}
    </ul>
  );
}

/** A slug that names no business (HTTP 404 from the loader), or a lookup
 *  in the browser that answered no business. Unbranded: there is no tenant to
 *  wear, and the unavailable state used to sit under a HoundStack header,
 *  the one page a prospect reaches when a tenant's link is wrong. */
function Unavailable({ compact = false }: { compact?: boolean }) {
  return (
    <TenantSignupShell orgName={null} compact={compact}>
      <div className="mx-auto max-w-2xl px-4 py-24 text-center sm:px-6">
        <h1 className="text-2xl font-semibold">This page isn't available</h1>
        <p className="mt-3 text-muted-foreground">
          Check the link with the business that sent it to you.
        </p>
      </div>
    </TenantSignupShell>
  );
}

/** The lookup failed in the browser and there is no form to keep. Same
 *  unbranded card as Unavailable: there is still no tenant to wear. */
function LoadFailed({ compact = false }: { compact?: boolean }) {
  return (
    <TenantSignupShell orgName={null} compact={compact}>
      <div className="mx-auto max-w-2xl px-4 py-24 text-center sm:px-6">
        <h1 className="text-2xl font-semibold">This page didn't load.</h1>
        <p className="mt-3 text-muted-foreground">Check your connection and try again.</p>
      </div>
    </TenantSignupShell>
  );
}

function SignupPageUnavailable() {
  return <Unavailable />;
}
