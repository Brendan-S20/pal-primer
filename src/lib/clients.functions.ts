import { COAT_TYPES } from "@/lib/groom";
import { writeRefused, readRefused } from "@/lib/error-tag";
import { agreementsNotSetUp } from "@/lib/agreements";
import { createServerFn } from "@tanstack/react-start";
import { refuseIfChanged, StaleWriteError } from "@/lib/stale-write";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requirePermission, resolveCaller } from "@/lib/authz.server";
import { shareCallerLookups } from "@/lib/caller-lookup.server";
import { buildClientNamePatch } from "@/lib/client-name";
import { optedOutByStop } from "@/lib/sms-keywords";
import { needsANamedDog, SERVER_NEEDS_A_NAMED_DOG, storedDogBreed } from "@/lib/new-client-dogs";
import { errorTag } from "@/lib/error-tag";

/**
 * Whether a new client is sent the welcome email: only when the person
 * creating them ticked the box AND there is an address to send it to. Unset
 * is no -- a pilot walking through setup must never email a real client by
 * surprise (onboarding audit 2026-11-09, D4).
 */
export function shouldSendWelcome(data: {
  sendWelcome?: boolean | null;
  primaryEmail?: string | null;
}): boolean {
  return data.sendWelcome === true && !!data.primaryEmail?.trim();
}

/** What a read needs of the signed-in request: its client and who is calling. */
type ReadContext = { supabase: any; userId: string };

async function resolveOrgId(supabase: any, userId: string): Promise<string> {
  // Through the shared gate, so a person whose access is turned off is
  // refused here as everywhere else (20261009180000).
  return (await resolveCaller(supabase, userId)).orgId;
}

/**
 * The caller's organization and a client to read its directory with: the
 * service role, once the caller has passed the directory gate (#617 review).
 *
 * WHY, measured on a real database (every migration replayed, 5,000 clients,
 * signed in as the owner): read through RLS, the first page of /clients hit
 * the authenticated role's statement timeout, the tiles took 4.3-4.8 s and a
 * picker 3-29 s. Every row of clients, properties and dogs runs its policy's
 * has_permission(auth.uid(), organization_id, ...) again, about 1.5-2 ms a
 * row, and a count, an order by name or an anti-join pays it for every
 * client in the book. Read this way, the same requests take 0.2-0.6 s and a
 * search 20-40 ms (tests/clients-at-scale.test.ts reproduces both).
 *
 * WHY IT IS THE SAME ANSWER. For a caller who passes `requirePermission(...,
 * "view_client_directory")` those policies return every row of the caller's
 * organization. The gate reads the caller's role through RLS, so an
 * unfinished two-step sign-in, a turned-off account or an expired
 * impersonation is refused there as it would have been row by row, and the
 * role map it checks is the one has_permission encodes (the TS/SQL parity
 * test pins them together). Every read made with `db` is filtered by
 * `orgId`. The one table whose policy asks for more than the directory is
 * invoices, which needs billing or financials: `seesInvoices` is false for
 * any other role, and callers then read no invoices, exactly as RLS gave
 * that role none, so its balances read zero.
 */
let serviceRoleModule: Promise<typeof import("@/integrations/supabase/client.server")> | null =
  null;
async function directoryReader(supabase: unknown, userId: string) {
  // Imported once and shared: every directory read in this file uses the one
  // module instance, whichever function asked first.
  serviceRoleModule ??= import("@/integrations/supabase/client.server");
  const [caller, { supabaseAdmin }] = await Promise.all([
    requirePermission(supabase, userId, "view_client_directory"),
    serviceRoleModule,
  ]);
  const { hasPermission } = await import("@/lib/permissions");
  return {
    orgId: caller.orgId,
    db: supabaseAdmin as any,
    seesInvoices:
      hasPermission(caller.role, "manage_client_billing", caller.overrides) ||
      hasPermission(caller.role, "view_financials", caller.overrides),
  };
}

/**
 * Every client of a business with the counts and balances the list shows.
 *
 * Read ORG-WIDE, never by id list (#617). This used to read the clients, then
 * fetch their properties, services and open invoices with
 * `.in("client_id", ids)`: every client id in one GET query string. At about
 * a thousand clients that URL was refused ("URI too long"), the read failed,
 * and every screen built on it went empty, including the New invoice and
 * One-off visit pickers. Filtering the same tables by organization_id selects
 * the same rows with a URL of fixed length. All four reads are paged, because
 * PostgREST stops at a thousand rows without saying so, and they run at once.
 */
async function loadClientRoster(supabase: any, orgId: string, seesInvoices: boolean) {
  const { fetchAllPagesConcurrently } = await import("@/lib/supabase-paging.server");
  // All aggregates must succeed before the roster can report counts or balances.
  const [clients, props, subs, invs] = await Promise.all([
    fetchAllPagesConcurrently<any>((a, b) =>
      supabase
        .from("clients")
        .select(
          "id, display_name, company, account_type, primary_email, primary_phone, active, created_at, credit_balance_cents, churn_score, comms_paused, tags, import_external_id",
        )
        .eq("organization_id", orgId)
        .order("created_at", { ascending: false })
        .order("id")
        .range(a, b),
    ),
    // Inactive dogs and archived properties are excluded HERE because
    // the client detail page excludes them there — PropertiesTab
    // counts `d.active !== false`, and the dog-mismatch warning on a
    // service compares the billed count against that number. Marking a
    // dog inactive is the documented alternative to deleting one, so
    // without this filter the list keeps showing a count that no other
    // surface agrees with: the same records, two answers.
    fetchAllPagesConcurrently<any>((a, b) =>
      supabase
        .from("properties")
        .select("id, client_id, street, postal_code, city, created_at, dogs(id, active, species)")
        .eq("organization_id", orgId)
        .is("archived_at", null)
        .order("created_at", { ascending: true })
        .order("id")
        .range(a, b),
    ),
    // ends_on is needed to tell an ended service from a running one —
    // see the isServiceEnded note below.
    fetchAllPagesConcurrently<any>((a, b) =>
      supabase
        .from("subscriptions")
        .select(
          "client_id, property_id, status, frequency, ends_on, account_type, dog_count, stay_id",
        )
        .eq("organization_id", orgId)
        .order("id")
        .range(a, b),
    ),
    seesInvoices
      ? fetchAllPagesConcurrently<any>((a, b) =>
          supabase
            .from("invoices")
            .select(
              "client_id, total_cents, credit_applied_cents, amount_paid_cents, deposit_for_invoice_id, status",
            )
            .eq("organization_id", orgId)
            .eq("status", "open")
            .order("id")
            .range(a, b),
        )
      : Promise.resolve([] as any[]),
  ]);
  return decorateClients(clients, props, subs, invs);
}

/** The today a service's ends_on is compared against, as the list has always
 *  worked it out. */
function rosterToday(): string {
  return new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/**
 * The counts and balances the list shows, worked out from a business's
 * clients and their properties, services and open invoices. Shared by the
 * whole-roster read and the one-page read (#617), so a row says the same
 * thing whichever way it was loaded.
 */
async function decorateClients(clients: any[], props: any[], subs: any[], invs: any[]) {
  const propsRes = { data: props };
  const subsRes = { data: subs };
  const invRes = { data: invs };
  const activeSubsByClient = new Map<string, number>();
  // Service-frequency label for the list view (punch list #15): distinct
  // active-subscription frequencies per client.
  const freqsByClient = new Map<string, string[]>();
  // "Active" has to mean the same thing here as it does on the client's own
  // Services tab, and it did not. This counted `status === 'active'` alone,
  // while the tab uses isServiceEnded — status canceled OR ends_on passed.
  // endSubscription only writes ends_on and leaves status 'active', so every
  // service a tenant has ever ENDED still counted here as one they are
  // running, and its frequency stayed in the client's chips.
  //
  // Latent until now: no row was in that state. Booking a one-off visit puts
  // one there every time, because a one_time service is created with
  // ends_on = the visit date — so from the day after each booking the client
  // would read as having an extra active service, permanently, and be
  // labelled "one_time" for a job finished months ago.
  const { isServiceEnded } = await import("@/lib/subscription-form");
  const todayISO = rosterToday();
  for (const s of subsRes.data ?? []) {
    if (!isServiceEnded(s as any, todayISO)) {
      activeSubsByClient.set(s.client_id, (activeSubsByClient.get(s.client_id) ?? 0) + 1);
      const f = (s as any).frequency as string | null;
      if (f) {
        const list = freqsByClient.get(s.client_id) ?? [];
        if (!list.includes(f)) list.push(f);
        freqsByClient.set(s.client_id, list);
      }
    }
  }
  // Dogs live on properties (dogs.property_id), so aggregate through the
  // property → client relationship instead of a non-existent dogs.client_id.
  // Counted by propertyDogTally, the rule the client record, a quote and My
  // Day use too (#429): the dog records when a property has any, otherwise
  // what its plan bills for. Before that this counted records alone, so a
  // client imported with a two-dog plan and no dog names read "0 dogs" here
  // and "2 dogs" on the quote and the tech's stop.
  //
  // Inactive dogs and archived properties are excluded because the client
  // detail page excludes them: PropertiesTab counts activeDogCount, and the
  // dog-mismatch warning compares the billed count against that number.
  const { activeDogCount, clientDogTally, propertyDogTally } = await import("@/lib/pets");
  const billedByProperty = new Map<string, number[]>();
  for (const s of (subsRes.data ?? []) as any[]) {
    // A stay's plan counts the pets on the stay, not dogs (#411).
    if (s.account_type !== "residential" || s.stay_id || !s.property_id) continue;
    if (isServiceEnded(s, todayISO)) continue;
    const list = billedByProperty.get(s.property_id) ?? [];
    list.push(s.dog_count);
    billedByProperty.set(s.property_id, list);
  }
  const talliesByClient = new Map<string, ReturnType<typeof propertyDogTally>[]>();
  // The oldest property's street, so two clients with the same name can be
  // told apart in a picker.
  const streetByClient = new Map<string, string>();
  // Every street, so the /clients search finds a client by any of them.
  const streetsByClient = new Map<string, string[]>();
  for (const p of (propsRes.data ?? []) as Array<{
    id: string;
    client_id: string;
    street: string | null;
    postal_code?: string | null;
    city?: string | null;
    dogs: Array<{ active?: boolean | null; species?: string | null }> | null;
  }>) {
    if (!p.client_id) continue;
    const tally = propertyDogTally(
      activeDogCount(Array.isArray(p.dogs) ? p.dogs : []),
      billedByProperty.get(p.id) ?? [],
    );
    talliesByClient.set(p.client_id, [...(talliesByClient.get(p.client_id) ?? []), tally]);
    if (p.street && !streetByClient.has(p.client_id)) streetByClient.set(p.client_id, p.street);
    // With its ZIP and town, so a search by either finds the client (R2-27).
    const words = [p.street, p.postal_code, p.city].filter((w): w is string => !!w);
    if (words.length)
      streetsByClient.set(p.client_id, [...(streetsByClient.get(p.client_id) ?? []), ...words]);
  }

  // Same AR math as Dashboard "AR Open" and Reports "Outstanding" (finding #7).
  const { outstandingByClient } = await import("@/lib/ar");
  const balanceByClient = outstandingByClient((invRes.data ?? []) as any[]);

  return clients.map((c: any) => ({
    ...c,
    dog_count: clientDogTally(talliesByClient.get(c.id) ?? []).count,
    /** "plan" when the count is what a plan bills for, not dog records. */
    dog_count_source: clientDogTally(talliesByClient.get(c.id) ?? []).source,
    street: streetByClient.get(c.id) ?? null,
    streets: streetsByClient.get(c.id) ?? [],
    active_subscription_count: activeSubsByClient.get(c.id) ?? 0,
    frequencies: freqsByClient.get(c.id) ?? [],
    outstanding_cents: balanceByClient.get(c.id) ?? 0,
  }));
}

export const listClients = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    // Full roster with contact info and balances — not for field techs.
    const { orgId, db, seesInvoices } = await directoryReader(supabase, userId);
    return { clients: await loadClientRoster(db, orgId, seesInvoices) };
  });

const clientsPageSchema = z.object({
  q: z.string().max(200).optional(),
  status: z.enum(["all", "active", "inactive", "outstanding", "at_risk", "no_plan"]).optional(),
  type: z.enum(["all", "residential", "commercial"]).optional(),
  tag: z.string().max(60).optional(),
  /** Every spelling of `tag` in use ("VIP", "vip"), from listClientsSummary.
   *  Tags are matched without regard to case, and Postgres arrays are not. */
  tagSpellings: z.array(z.string().max(60)).max(20).optional(),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  /** Every matching row, for Export CSV. */
  all: z.boolean().optional(),
});

/** The tile filters: an at-risk client scores this or more. Same number as
 *  isAtRisk in lib/client-roster.ts. */
const AT_RISK_SCORE = 60;

/** Columns of a client row on the list, and what is embedded to work out its
 *  counts and balance. Read for one page of clients at a time. */
const CLIENT_ROW_SELECT_NO_INVOICES =
  "id, display_name, company, account_type, primary_email, primary_phone, active, created_at, credit_balance_cents, churn_score, comms_paused, tags, import_external_id, " +
  "properties(id, street, created_at, archived_at, dogs(id, active, species)), " +
  "subscriptions(property_id, status, frequency, ends_on, account_type, dog_count, stay_id)";
/** The same, with the open invoices for the balance. Only for a caller whose
 *  role the invoices policy lets read them (directoryReader's seesInvoices):
 *  a dispatcher's request does not ask for invoices at all. */
const CLIENT_ROW_SELECT =
  CLIENT_ROW_SELECT_NO_INVOICES +
  ", invoices(total_cents, credit_applied_cents, amount_paid_cents, deposit_for_invoice_id, status)";

/** What a search or a balance is checked against: a client's own words and
 *  every street, nothing the list shows but does not search. */
const CLIENT_MATCH_SELECT =
  "id, created_at, display_name, company, first_name, last_name, primary_email, primary_phone, import_external_id, tags, active, churn_score, properties(street, postal_code, city, archived_at)";

/** A client's services that have not ended, for the "No service plan"
 *  anti-join. On every clients select that applyClientFilters narrows, and
 *  cut to one row when that filter is off. */
const RUNNING_EMBED = ", running:subscriptions(id)";
/** The open invoices of a client with any, for "Has balance". */
const OWED_EMBED =
  ", owed:invoices!inner(client_id, total_cents, credit_applied_cents, amount_paid_cents, deposit_for_invoice_id, status)";
/** The properties whose street a search matched. */
const STREET_HIT_EMBED = ", hit:properties!inner(street, archived_at)";

const CLIENT_PAGE_SELECT = CLIENT_ROW_SELECT + RUNNING_EMBED;
const CLIENT_PAGE_SELECT_NO_INVOICES = CLIENT_ROW_SELECT_NO_INVOICES + RUNNING_EMBED;
const MATCH_SELECT = CLIENT_MATCH_SELECT + RUNNING_EMBED;
const MATCH_OWED_SELECT = CLIENT_MATCH_SELECT + RUNNING_EMBED + OWED_EMBED;
const MATCH_STREET_SELECT = CLIENT_MATCH_SELECT + RUNNING_EMBED + STREET_HIT_EMBED;
const MATCH_OWED_STREET_SELECT =
  CLIENT_MATCH_SELECT + RUNNING_EMBED + OWED_EMBED + STREET_HIT_EMBED;

/**
 * Every filter the database can apply itself, on a clients query that
 * selected RUNNING_EMBED (#617).
 *
 * "No service plan" is an anti-join: the `running` embed holds a client's
 * services that have not ended (isServiceEnded: canceled, or ends_on today or
 * before), and `running=is.null` keeps the clients with none. So the filter,
 * the count and the page all come from Postgres, with no service read into
 * this Worker. A balance cannot be filtered the same way (it is a sum over
 * three columns), and neither can the accent-blind search, so those two are
 * narrowed by the caller and finished in matchingClientIds.
 */
function applyClientFilters(
  b: any,
  orgId: string,
  f: z.infer<typeof clientsPageSchema>,
  today: string,
) {
  const status = f.status ?? "all";
  b = b.eq("organization_id", orgId);
  if (f.type && f.type !== "all") b = b.eq("account_type", f.type);
  if (f.tag && f.tag !== "all") {
    const spellings = [...new Set([f.tag, ...(f.tagSpellings ?? [])])];
    b = b.overlaps("tags", spellings);
  }
  if (status === "active") b = b.eq("active", true);
  if (status === "inactive") b = b.eq("active", false);
  if (status === "at_risk") b = b.gte("churn_score", AT_RISK_SCORE);
  if (status === "no_plan") {
    b = b
      .eq("active", true)
      .neq("running.status", "canceled")
      .or(`ends_on.is.null,ends_on.gt.${today}`, { referencedTable: "running" })
      .is("running", null);
  } else {
    b = b.limit(1, { referencedTable: "running" });
  }
  return b;
}

/** Turn embedded rows back into the flat lists decorateClients reads. */
async function decorateEmbedded(rows: any[], seesInvoices: boolean) {
  const props: any[] = [];
  const subs: any[] = [];
  const invs: any[] = [];
  const clients = rows.map((r) => {
    const { properties, subscriptions, invoices, running: _running, ...c } = r;
    const live = ((properties ?? []) as any[])
      .filter((p) => !p.archived_at)
      .sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)));
    for (const p of live) props.push({ ...p, client_id: c.id });
    for (const s of (subscriptions ?? []) as any[]) subs.push({ ...s, client_id: c.id });
    for (const i of (seesInvoices ? (invoices ?? []) : []) as any[]) {
      if (i.status === "open") invs.push({ ...i, client_id: c.id });
    }
    return c;
  });
  return decorateClients(clients, props, subs, invs);
}

/** Newest first, as the list has always been ordered. */
const byNewest = (x: any, y: any) =>
  String(y.created_at).localeCompare(String(x.created_at)) ||
  String(x.id).localeCompare(String(y.id));

/**
 * The clients a search or the balance filter keeps, in list order: ids only,
 * then the caller reads the one page it shows. The SQL narrowing is a
 * superset (one anchor word, an open invoice), read to the end so nothing
 * past a first batch is missed, and clientMatchesQuery and the balance have
 * the last word.
 */
async function matchingClientIds(
  supabase: any,
  orgId: string,
  f: z.infer<typeof clientsPageSchema>,
  today: string,
): Promise<string[]> {
  const { fetchAllPagesConcurrently } = await import("@/lib/supabase-paging.server");
  const { clientMatchesQuery, clientSearchOrFilter, placeSearchOrFilter, placesOf } =
    await import("@/lib/client-search");
  const { outstandingByClient } = await import("@/lib/ar");
  const q = (f.q ?? "").trim();
  const owing = f.status === "outstanding";
  // One call site per select, so every select here can be read off the
  // source (tests/an-embed-names-its-foreign-key.test.ts).
  const base = (street: boolean) =>
    owing
      ? street
        ? supabase.from("clients").select(MATCH_OWED_STREET_SELECT)
        : supabase.from("clients").select(MATCH_OWED_SELECT)
      : street
        ? supabase.from("clients").select(MATCH_STREET_SELECT)
        : supabase.from("clients").select(MATCH_SELECT);
  const read = (street: boolean, narrow: (b: any) => any) =>
    fetchAllPagesConcurrently<any>((from, to) => {
      let b = applyClientFilters(base(street), orgId, f, today);
      if (owing) b = b.eq("owed.status", "open");
      return narrow(b).order("created_at", { ascending: false }).order("id").range(from, to);
    });

  let candidates: any[];
  if (!q) candidates = await read(false, (b) => b);
  else {
    const or = clientSearchOrFilter(q);
    const place = placeSearchOrFilter(q);
    const [byClient, byStreet] = await Promise.all([
      or ? read(false, (b) => b.or(or)) : Promise.resolve([]),
      place
        ? read(true, (b) => b.or(place, { referencedTable: "hit" }).is("hit.archived_at", null))
        : Promise.resolve([]),
    ]);
    const byId = new Map<string, any>();
    for (const c of [...byClient, ...byStreet]) if (!byId.has(c.id)) byId.set(c.id, c);
    candidates = [...byId.values()];
  }

  return candidates
    .filter((c) => {
      if (owing && !((outstandingByClient(c.owed ?? []).get(c.id) ?? 0) > 0)) return false;
      if (!q) return true;
      return clientMatchesQuery({ ...c, streets: placesOf(c.properties) }, q);
    })
    .sort(byNewest)
    .map((c) => c.id as string);
}

/**
 * One page of /clients, filtered and searched in the database (#617).
 *
 * The first version of this read the whole book (every client, property,
 * service and open invoice: about twenty requests at 5,000 clients) on every
 * page turn, filter and keystroke, then sliced 50 rows off it. Now:
 *
 *   * no search, any filter but "Has balance": ONE request. Postgres filters,
 *     counts and pages, and embeds the page's own properties, services and
 *     invoices for the counts on each row.
 *   * a search, or "Has balance": the matching ids first (a narrow read of
 *     the clients that can match, not the book), then one request per 25 of
 *     the page's ids for its rows.
 *
 * The tiles and the tag list are the whole book and do not change when the
 * page does, so they are listClientsSummary, which the page asks for once.
 * Export CSV (`all`) is the one caller that wants every row, and gets them.
 */
async function loadClientsPage(data: z.infer<typeof clientsPageSchema>, context: ReadContext) {
  const {
    orgId,
    db: supabase,
    seesInvoices,
  } = await directoryReader(context.supabase, context.userId);
  const { filterRoster, CLIENTS_PAGE_SIZE } = await import("@/lib/client-roster");
  const offset = data.offset ?? 0;
  const limit = data.limit ?? CLIENTS_PAGE_SIZE;
  const today = rosterToday();
  const lean = (rows: any[]) => rows.map(({ streets: _s, ...r }) => r);

  if (data.all) {
    const matched = filterRoster(await loadClientRoster(supabase, orgId, seesInvoices), data);
    return { rows: lean(matched), matched: matched.length, offset: 0 };
  }

  // "Has balance" reads invoices; a role that cannot see them had no
  // balances under RLS, so nobody matched, and nobody does here.
  if (data.status === "outstanding" && !seesInvoices) return { rows: [], matched: 0, offset };

  const q = (data.q ?? "").trim();
  if (!q && data.status !== "outstanding") {
    const {
      data: rows,
      error,
      count,
    } = await applyClientFilters(
      seesInvoices
        ? supabase
            .from("clients")
            .select(CLIENT_PAGE_SELECT, { count: "exact" })
            .eq("invoices.status", "open")
        : supabase.from("clients").select(CLIENT_PAGE_SELECT_NO_INVOICES, { count: "exact" }),
      orgId,
      data,
      today,
    )
      .is("properties.archived_at", null)
      .order("created_at", { ascending: false })
      .order("id")
      .range(offset, offset + limit - 1);
    if (error) throw readRefused(error, "loadClientsPage");
    return {
      rows: lean(await decorateEmbedded(rows ?? [], seesInvoices)),
      matched: count ?? 0,
      offset,
    };
  }

  const ids = await matchingClientIds(supabase, orgId, data, today);
  const pageIds = ids.slice(offset, offset + limit);
  const { idChunks } = await import("@/lib/supabase-paging.server");
  const reads = await Promise.all(
    idChunks(pageIds, 25).map((chunk) =>
      (seesInvoices
        ? supabase.from("clients").select(CLIENT_ROW_SELECT).eq("invoices.status", "open")
        : supabase.from("clients").select(CLIENT_ROW_SELECT_NO_INVOICES)
      )
        .eq("organization_id", orgId)
        .in("id", chunk)
        .is("properties.archived_at", null),
    ),
  );
  const got: any[] = [];
  for (const r of reads) {
    if (r.error) throw readRefused(r.error, "loadClientsPage");
    got.push(...(r.data ?? []));
  }
  const rows = await decorateEmbedded(got, seesInvoices);
  const at = new Map(pageIds.map((id, i) => [id, i]));
  rows.sort((x: any, y: any) => (at.get(x.id) ?? 0) - (at.get(y.id) ?? 0));
  return { rows: lean(rows), matched: ids.length, offset };
}

export const listClientsPage = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => clientsPageSchema.parse(d ?? {}))
  .handler(async ({ data, context }) => loadClientsPage(data, context));

/**
 * The tiles over /clients and the tags in use: the whole book, so they are
 * asked for once per visit rather than with every page (#617). Counts come
 * from Postgres (`count=exact` with no rows); only the open invoices, for the
 * amount owed, and the tags, for the tag filter, are read.
 */
async function loadClientsSummary(context: ReadContext) {
  const reader = await directoryReader(context.supabase, context.userId);
  const today = rosterToday();
  // One database function when the database has it (#900); the table reads
  // below are the answer until it does, and the answer it must match.
  const fromFunction = await readClientsSummaryFunction(context.supabase, reader.orgId, today);
  return fromFunction ?? (await loadClientsSummaryFromTables(reader, today));
}

const SUMMARY_FUNCTION_RETRY_MS = 120_000;
let summaryFunctionMissingUntil = 0;

type ClientsSummary = {
  stats: {
    total: number;
    active: number;
    outstanding: number;
    owedTotal: number;
    atRisk: number;
    noPlan: number;
  };
  tags: string[];
  tagSpellings: Record<string, string[]>;
};

/**
 * `public.clients_summary` (20261203010000): the four counts, the balances and
 * the tag spellings in one call, made with the person's own key so the
 * function sees who is asking and checks it itself. Null only when the
 * database does not have the function yet (PostgREST says PGRST202, Postgres
 * 42883), so the page keeps working until the migration is applied. A refusal
 * stays a refusal and any other failure is thrown: neither is answered by
 * reading the same tables a second way.
 */
async function readClientsSummaryFunction(
  supabase: any,
  orgId: string,
  today: string,
): Promise<ClientsSummary | null> {
  if (typeof supabase?.rpc !== "function") return null;
  // Not asked again for a couple of minutes once the database has said it
  // does not have the function: until the migration is applied, every cold
  // load would otherwise spend a failed round trip first. This remembers
  // only that "the function does not exist yet", never an answer, a person
  // or a business; when it lapses the next load asks again.
  if (Date.now() < summaryFunctionMissingUntil) return null;
  const { data, error } = await supabase.rpc("clients_summary" as any, {
    _org_id: orgId,
    _today: today,
    _at_risk_score: AT_RISK_SCORE,
  });
  if (error) {
    if (error.code === "PGRST202" || error.code === "42883") {
      summaryFunctionMissingUntil = Date.now() + SUMMARY_FUNCTION_RETRY_MS;
      return null;
    }
    if (error.code === "42501") throw new Error("Not authorized");
    throw readRefused(error, "readClientsSummaryFunction");
  }
  const r = data as Record<string, unknown> | null;
  const num = (k: string) => Number(r?.[k]);
  const counts = [
    "total",
    "active",
    "at_risk",
    "no_plan",
    "outstanding_clients",
    "owed_total_cents",
  ].map(num);
  const spellingsIn = r?.tag_spellings;
  if (
    !r ||
    counts.some((n) => !Number.isFinite(n)) ||
    !spellingsIn ||
    typeof spellingsIn !== "object" ||
    Array.isArray(spellingsIn)
  ) {
    // A shape this page does not know is not an answer to show as zeros.
    throw new Error("clients_summary returned an unexpected answer");
  }
  const tagSpellings = Object.fromEntries(
    Object.entries(spellingsIn as Record<string, unknown>).map(([lc, v]) => [
      lc,
      (Array.isArray(v) ? v : []).map(String).slice(0, 20),
    ]),
  ) as Record<string, string[]>;
  const [total, active, atRisk, noPlan, outstanding, owedTotal] = counts;
  return {
    stats: { total, active, outstanding, owedTotal, atRisk, noPlan },
    // Spelled as the list first shows it, in the order the page has always
    // sorted them.
    tags: Object.values(tagSpellings)
      .map((spellings) => spellings[0])
      .filter((t): t is string => typeof t === "string")
      .sort((x, y) => x.localeCompare(y)),
    tagSpellings,
  };
}

async function loadClientsSummaryFromTables(
  { orgId, db: supabase, seesInvoices }: { orgId: string; db: any; seesInvoices: boolean },
  today: string,
): Promise<ClientsSummary> {
  const { fetchAllPagesCounted } = await import("@/lib/supabase-paging.server");
  const { outstandingByClient } = await import("@/lib/ar");
  const head = async (status: z.infer<typeof clientsPageSchema>["status"]) => {
    const { count, error } = await applyClientFilters(
      supabase.from("clients").select("id, running:subscriptions(id)", { count: "exact" }),
      orgId,
      { status },
      today,
    ).range(0, 0);
    if (error) throw readRefused(error, "loadClientsSummaryFromTables");
    return count ?? 0;
  };
  const [total, active, atRisk, noPlan, invs, tagged] = await Promise.all([
    head("all"),
    head("active"),
    head("at_risk"),
    head("no_plan"),
    !seesInvoices
      ? Promise.resolve([] as any[])
      : fetchAllPagesCounted<any>((a, b, counted) =>
          supabase
            .from("invoices")
            .select(
              "client_id, total_cents, credit_applied_cents, amount_paid_cents, deposit_for_invoice_id, status",
              counted ? { count: "exact" } : undefined,
            )
            .eq("organization_id", orgId)
            .eq("status", "open")
            .order("id")
            .range(a, b),
        ),
    fetchAllPagesCounted<{ tags: string[] | null }>((a, b, counted) =>
      supabase
        .from("clients")
        .select("tags", counted ? { count: "exact" } : undefined)
        .eq("organization_id", orgId)
        .filter("tags", "neq", "{}")
        // The list's own order, so a tag is spelled as the list first shows it.
        .order("created_at", { ascending: false })
        .order("id")
        .range(a, b),
    ),
  ]);
  const owed = outstandingByClient(invs as any[]);
  let owedTotal = 0;
  for (const v of owed.values()) owedTotal += v;
  // Every tag in use, spelled as it was first seen, and every spelling of
  // it, which the page sends back when it filters by that tag.
  const spellings = new Map<string, Set<string>>();
  for (const c of tagged) {
    for (const t of c.tags ?? []) {
      const lc = t.toLowerCase();
      if (!spellings.has(lc)) spellings.set(lc, new Set());
      spellings.get(lc)!.add(t);
    }
  }
  const tags = [...spellings.values()].map((set) => [...set][0]).sort((x, y) => x.localeCompare(y));
  return {
    stats: { total, active, outstanding: owed.size, owedTotal, atRisk, noPlan },
    tags,
    tagSpellings: Object.fromEntries(
      [...spellings.entries()].map(([lc, set]) => [lc, [...set].slice(0, 20)]),
    ) as Record<string, string[]>,
  };
}

export const listClientsSummary = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => loadClientsSummary(context));

const searchClientsSchema = z.object({
  q: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(50).optional(),
  /** Leave archived clients out (the pickers); Cmd-K finds them too. */
  activeOnly: z.boolean().optional(),
  /** One client by id: the one a picker opens already holding (a draft
   *  quote's client), so it can show the name without the roster. */
  id: z.string().uuid().optional(),
});

/**
 * Find clients by what a person types: the pickers and Cmd-K (#617).
 *
 * The pickers used to load the whole roster into a <select>, which is the
 * read that failed at a thousand clients and left them empty; Cmd-K matched
 * display names only, accent-sensitively. This narrows in SQL with a short
 * filter (one word, never an id list), then applies the same rule the
 * /clients search does (lib/client-search.ts): name, company, email, tags,
 * street and import id without regard to case or accents, a phone number by
 * its digits. An empty query returns the first clients by name, so a picker
 * opened with nothing typed is never blank.
 */
export const searchClients = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => searchClientsSchema.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const { orgId, db: supabase } = await directoryReader(context.supabase, context.userId);
    const { clientMatchesQuery, clientSearchOrFilter, placeSearchOrFilter, placesOf } =
      await import("@/lib/client-search");
    const q = (data.q ?? "").trim();
    const limit = data.limit ?? 20;
    const cols =
      "id, display_name, company, first_name, last_name, primary_email, primary_phone, import_external_id, tags, active";
    const scoped = (select: string) => {
      let b = supabase.from("clients").select(select).eq("organization_id", orgId);
      if (data.activeOnly) b = b.eq("active", true);
      return b;
    };
    const firstStreet = (props: any): string | null => {
      const list = (Array.isArray(props) ? props : props ? [props] : []).filter(
        (p: any) => !p.archived_at && p.street,
      );
      list.sort((a: any, b: any) => String(a.created_at).localeCompare(String(b.created_at)));
      return list[0]?.street ?? null;
    };
    const shape = (c: any) => ({
      id: c.id as string,
      display_name: (c.display_name as string | null) ?? "",
      primary_email: (c.primary_email as string | null) ?? null,
      primary_phone: (c.primary_phone as string | null) ?? null,
      active: c.active !== false,
      street: firstStreet(c.properties),
    });

    if (data.id) {
      const { data: rows, error } = await scoped(
        `${cols}, properties(street, archived_at, created_at)`,
      )
        .eq("id", data.id)
        .limit(1);
      if (error) throw readRefused(error, "searchClients");
      return { clients: ((rows ?? []) as any[]).map(shape) };
    }

    if (!q) {
      const { data: rows, error } = await scoped(
        `${cols}, properties(street, archived_at, created_at)`,
      )
        .order("display_name")
        .limit(limit);
      if (error) throw readRefused(error, "searchClients");
      return { clients: ((rows ?? []) as any[]).map(shape) };
    }

    const or = clientSearchOrFilter(q);
    const place = placeSearchOrFilter(q);
    // The SQL filter is a superset built from one word, and clientMatchesQuery
    // has the last word. So candidates are read a batch at a time until there
    // are `limit` real matches or nothing is left: a fixed first batch could
    // be all near misses ("oak" for "oak 4400") and hide every real match
    // behind it.
    // The first batch is small, so the usual search is one round trip; each
    // one after it is twice the size, up to PostgREST's thousand, so a long
    // tail of near misses is a few round trips rather than dozens.
    const firstBatch = Math.max(limit * 4, 60);
    const MAX_CANDIDATES = 5_000;
    const byId = new Map<string, any>();
    const hitIds = new Set<string>();
    const sources = [
      or
        ? (from: number, size: number) =>
            scoped(`${cols}, properties(street, postal_code, city, archived_at, created_at)`)
              .or(or)
              .order("display_name")
              .order("id")
              .range(from, from + size - 1)
        : null,
      place
        ? (from: number, size: number) =>
            scoped(
              `${cols}, properties(street, postal_code, city, archived_at, created_at), hit:properties!inner(street, archived_at)`,
            )
              .or(place, { referencedTable: "hit" })
              .is("hit.archived_at", null)
              .order("display_name")
              .order("id")
              .range(from, from + size - 1)
        : null,
    ];
    const done = sources.map((s) => !s);
    for (
      let from = 0, size = firstBatch;
      done.includes(false) && from < MAX_CANDIDATES;
      from += size, size = Math.min(size * 2, 1_000)
    ) {
      const results = await Promise.all(
        sources.map((s, k) => (done[k] || !s ? Promise.resolve(null) : s(from, size))),
      );
      results.forEach((r, k) => {
        if (!r) return;
        if (r.error) throw readRefused(r.error, "searchClients");
        const rows = (r.data ?? []) as any[];
        if (rows.length < size) done[k] = true;
        for (const c of rows) {
          if (byId.has(c.id)) continue;
          const entry = { ...c, streets: placesOf(c.properties) };
          byId.set(c.id, entry);
          if (clientMatchesQuery(entry, q)) hitIds.add(c.id);
        }
      });
      if (hitIds.size >= limit) break;
    }
    const hits = [...hitIds]
      .map((id) => byId.get(id))
      .sort((a, b) => String(a.display_name ?? "").localeCompare(String(b.display_name ?? "")))
      .slice(0, limit);
    return { clients: (hits as any[]).map(shape) };
  });

const getClientSchema = z.object({ clientId: z.string().uuid() });

export const getClient = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => getClientSchema.parse(data))
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    // Contact info, notes, and the portal token — not for field techs.
    await requirePermission(supabase, context.userId, "view_client_directory");
    const { data: client, error } = await supabase
      .from("clients")
      .select(
        "id, display_name, first_name, last_name, company, account_type, primary_email, primary_phone, active, created_at, notes, portal_token, sms_opt_out, email_opt_out, comms_paused, sms_consent_at, sms_consent_phone, sms_consent_text, sms_consent_source, referral_code, referred_by_client_id, referral_applied_at, review_asked_at, review_submitted_at, tags, preferred_contact, referral_source, churn_score, autopay_paused, billing_frequency, dna_compliance_enabled, tax_exempt, emergency_contact_name, emergency_contact_phone, emergency_contact_may_approve_vet, vet_treatment_limit_cents, updated_at, organization_id",
      )
      .eq("id", data.clientId)
      .single();
    if (error) throw readRefused(error, "getClient");
    // Why texting is off, for the Texting consent panel.
    const opted_out_by_stop = client.sms_opt_out
      ? await optedOutByStop(supabase, client)
      : false;
    return { client: { ...client, opted_out_by_stop } };
  });

export const getFieldClientInfo = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => getClientSchema.parse(data))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const caller = await resolveCaller(supabase, userId);
    const canReadDirectory = caller.role !== "tech";
    // The lines of the tech's own visits to this client (#560): the page's
    // hazard words follow the work the tech does here, not the business.
    // Null for the office, which reads the business's lines.
    let ownVisitLines: (string | null)[] | null = null;

    if (!canReadDirectory) {
      const { data: staff, error: staffErr } = await supabase
        .from("staff")
        .select("id, organization_id, active")
        .eq("user_id", userId)
        .eq("organization_id", caller.orgId)
        .maybeSingle();
      if (staffErr) throw readRefused(staffErr, "getFieldClientInfo");
      if (!staff?.id || staff.active === false) throw new Error("Not authorized");

      const { data: assigned, error: visitErr } = await supabase
        .from("visits")
        .select("id, services(service_line)")
        .eq("client_id", data.clientId)
        .eq("organization_id", caller.orgId)
        .eq("assigned_staff_id", staff.id)
        .neq("status", "canceled")
        .limit(50);
      if (visitErr) throw readRefused(visitErr, "getFieldClientInfo");
      if (!assigned?.length) throw new Error("Not authorized");
      ownVisitLines = assigned.map((v: { services?: unknown }) => {
        const s = (Array.isArray(v.services) ? v.services[0] : v.services) as
          { service_line?: string | null } | null | undefined;
        return s?.service_line ?? null;
      });
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: client, error: clientErr } = await supabaseAdmin
      .from("clients")
      .select("id, organization_id, display_name, account_type, primary_phone, notes")
      .eq("id", data.clientId)
      .eq("organization_id", caller.orgId)
      .maybeSingle();
    if (clientErr) throw readRefused(clientErr, "getFieldClientInfo");
    if (!client) throw new Error("Client not found");

    const { data: properties, error: propErr } = await supabaseAdmin
      .from("properties")
      .select(
        "id, label, street, city, region, postal_code, parking_notes, van_power_available, van_water_available, access_notes, yard_size, invisible_fence, escape_risk, dog_in_yard_during_service, aggressive_dog, bees_wasps, sharp_objects, slippery_surfaces, do_not_enter_if_dog_out, hazard_notes, archived_at",
      )
      .eq("client_id", data.clientId)
      .eq("organization_id", caller.orgId)
      .is("archived_at", null)
      .order("street");
    if (propErr) throw readRefused(propErr, "getFieldClientInfo");
    const { accessFor, readPropertyAccess } = await import("@/lib/property-access");
    const access = await readPropertyAccess(
      supabase,
      (properties ?? []).map((p) => p.id),
    );

    const propertyIds = (properties ?? []).map((p) => p.id);
    const { data: dogs, error: dogErr } = propertyIds.length
      ? await supabaseAdmin
          .from("dogs")
          .select(
            "id, property_id, name, breed, weight_class, coat_type, weight_lb, temperament, notes, active, species, species_note",
          )
          .in("property_id", propertyIds)
          .order("name")
      : { data: [], error: null };
    if (dogErr) throw readRefused(dogErr, "getFieldClientInfo");

    const { loadVaccineSettings } = await import("@/lib/vaccines.server");
    const vaccineSettings = await loadVaccineSettings(supabase, caller.orgId);
    const vaccineStatuses: Record<string, import("@/lib/vaccines").VaccineState> = {};
    if (vaccineSettings.enabled && dogs?.length) {
      // Use the caller for pet and record reads so property access still applies.
      const { data: visibleDogs, error: visibleError } = await supabase
        .from("dogs")
        .select("id")
        .in(
          "id",
          dogs.map((d) => d.id),
        )
        .eq("organization_id", caller.orgId);
      if (visibleError) throw readRefused(visibleError, "getFieldClientInfo");
      const ids = (visibleDogs ?? []).map((d) => d.id);
      if (ids.length) {
        const { data: records, error } = await supabase
          .from("pet_vaccinations")
          .select("dog_id, vaccine, expires_on, source, verified_at, rejected_at")
          .in("dog_id", ids)
          .eq("organization_id", caller.orgId);
        if (error) throw readRefused(error, "getFieldClientInfo");
        const { vaccineStatus } = await import("@/lib/vaccines");
        for (const id of ids)
          vaccineStatuses[id] = vaccineStatus(
            (records ?? []).filter((r) => r.dog_id === id),
            vaccineSettings.required,
            vaccineSettings.today,
          ).overall;
      }
    }
    return {
      client,
      properties: (properties ?? []).map((p) => ({ ...p, ...accessFor(access, p.id) })),
      dogs: (dogs ?? [])
        .filter((d: any) => d.active !== false)
        .map((d) => (vaccineStatuses[d.id] ? { ...d, vaccine_status: vaccineStatuses[d.id] } : d)),
      ownVisitLines,
    };
  });

/** Edit-client drawer (client detail refactor): contact, status, tags,
 * preferences. Billing addresses live in Stripe, never here. */
export const updateClient = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        clientId: z.string().uuid(),
        displayName: z.string().min(1).max(200).optional(),
        firstName: z.string().max(100).nullable().optional(),
        lastName: z.string().max(100).nullable().optional(),
        company: z.string().max(200).nullable().optional(),
        primaryEmail: z.string().email().max(200).or(z.literal("")).optional(),
        primaryPhone: z.string().max(40).optional(),
        accountType: z.enum(["residential", "commercial"]).optional(),
        active: z.boolean().optional(),
        tags: z.array(z.string().min(1).max(40)).max(30).optional(),
        preferredContact: z.enum(["sms", "email", "phone"]).nullable().optional(),
        referralSource: z.string().max(200).nullable().optional(),
        smsOptOut: z.boolean().optional(),
        emailOptOut: z.boolean().optional(),
        // Import comms hold (office toggle on the client header): lift — or
        // re-apply — the automated-communications pause for imported clients.
        commsPaused: z.boolean().optional(),
        billingFrequency: z
          .enum(["after_each_visit", "weekly", "monthly", "quarterly", "yearly"])
          .optional(),
        // No sales tax on this client's invoices. A billing decision, so it
        // takes the billing permission below.
        taxExempt: z.boolean().optional(),
        // Who the sitter calls, and what they may spend on the vet (#411).
        emergencyContactName: z.string().max(200).nullable().optional(),
        emergencyContactPhone: z.string().max(40).nullable().optional(),
        emergencyContactMayApproveVet: z.boolean().optional(),
        vetTreatmentLimitCents: z.number().int().min(0).max(10_000_000).nullable().optional(),
        // The client's updated_at when the form was opened (#655). Sent, the
        // save is refused if somebody else saved this client since.
        expectedUpdatedAt: z.string().max(64).nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    // Archiving/reactivating a client (the `active` flag) shuts service and
    // billing down — that's a manager-class write, not a directory edit, so a
    // dispatcher token can't bulk-archive the book. Other contact-level edits
    // keep the directory gate.
    await requirePermission(
      supabase,
      userId,
      data.active !== undefined || data.taxExempt !== undefined
        ? "manage_client_billing"
        : "view_client_directory",
    );

    const { data: beforeRow, error: beforeErr } = await supabase
      .from("clients")
      .select(
        "display_name, first_name, last_name, company, primary_email, primary_phone, account_type, active, tags, preferred_contact, referral_source, sms_opt_out, email_opt_out, comms_paused, tax_exempt, emergency_contact_name, emergency_contact_phone, emergency_contact_may_approve_vet, vet_treatment_limit_cents, updated_at",
      )
      .eq("id", data.clientId)
      .single();
    if (beforeErr) throw writeRefused(beforeErr, "updateClient");
    // Two people editing one client: the second save is refused rather than
    // quietly replacing the first (#655). Checked again in the UPDATE below,
    // so a save landing between this read and that write is caught too.
    refuseIfChanged(
      (beforeRow as { updated_at?: string | null }).updated_at,
      data.expectedUpdatedAt,
    );

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    const changed: string[] = [];
    const namePatch = buildClientNamePatch(data, beforeRow);
    Object.assign(patch, namePatch.patch);
    if (namePatch.changed) changed.push("name");
    if (data.primaryEmail !== undefined) {
      patch.primary_email = data.primaryEmail || null;
      changed.push("email");
    }
    if (data.primaryPhone !== undefined) {
      patch.primary_phone = data.primaryPhone || null;
      changed.push("phone");
    }
    if (data.accountType !== undefined) {
      patch.account_type = data.accountType;
      changed.push("client type");
    }
    if (data.active !== undefined) {
      patch.active = data.active;
      changed.push("status");
    }
    if (data.tags !== undefined) {
      patch.tags = data.tags;
      changed.push("tags");
    }
    if (data.preferredContact !== undefined) {
      patch.preferred_contact = data.preferredContact;
      changed.push("preferred contact");
    }
    if (data.referralSource !== undefined) {
      patch.referral_source = data.referralSource || null;
      changed.push("referral source");
    }
    if (data.smsOptOut !== undefined) {
      patch.sms_opt_out = data.smsOptOut;
      changed.push("SMS preference");
    }
    if (data.emailOptOut !== undefined) {
      patch.email_opt_out = data.emailOptOut;
      changed.push("email preference");
    }
    if (data.commsPaused !== undefined) {
      patch.comms_paused = data.commsPaused;
      changed.push("communications hold");
    }
    if (data.billingFrequency !== undefined) {
      patch.billing_frequency = data.billingFrequency;
      changed.push("billing cadence");
    }
    if (data.emergencyContactName !== undefined) {
      patch.emergency_contact_name = data.emergencyContactName?.trim() || null;
      changed.push("emergency contact");
    }
    if (data.emergencyContactPhone !== undefined) {
      patch.emergency_contact_phone = data.emergencyContactPhone?.trim() || null;
      if (!changed.includes("emergency contact")) changed.push("emergency contact");
    }
    if (data.emergencyContactMayApproveVet !== undefined) {
      patch.emergency_contact_may_approve_vet = data.emergencyContactMayApproveVet;
      if (!changed.includes("emergency contact")) changed.push("emergency contact");
    }
    if (data.vetTreatmentLimitCents !== undefined) {
      patch.vet_treatment_limit_cents = data.vetTreatmentLimitCents;
      changed.push("vet treatment limit");
    }
    if (data.taxExempt !== undefined) {
      patch.tax_exempt = data.taxExempt;
      changed.push("sales tax exemption");
    }
    if (changed.length === 0) {
      return {
        ok: true,
        updatedAt: (beforeRow as { updated_at?: string | null }).updated_at ?? null,
      };
    }

    let write = supabase
      .from("clients")
      .update(patch as never)
      .eq("id", data.clientId);
    if (data.expectedUpdatedAt !== undefined) {
      const loaded = (beforeRow as { updated_at?: string | null }).updated_at ?? null;
      write = loaded == null ? write.is("updated_at", null) : write.eq("updated_at", loaded);
    }
    const { data: rows, error } = await write.select("id, organization_id, updated_at");
    if (error) throw writeRefused(error, "updateClient");
    const row = rows?.[0];
    if (!row) {
      // The row was there a moment ago, so a guarded write that touched
      // nothing means somebody saved in between.
      if (data.expectedUpdatedAt !== undefined) throw new StaleWriteError();
      throw new Error("Client not found");
    }

    const beforeChanged: Record<string, unknown> = {};
    const afterChanged: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (k === "updated_at") continue;
      beforeChanged[k] = (beforeRow as any)?.[k] ?? null;
      afterChanged[k] = v;
    }

    const { logActivity } = await import("@/lib/activity.server");
    await logActivity(supabase, {
      orgId: row.organization_id,
      clientId: row.id,
      actorUserId: userId,
      kind: "client.updated",
      summary: `Updated client ${changed.join(", ")}`,
      meta: { fields: changed, before: beforeChanged, after: afterChanged },
    });
    return { ok: true, updatedAt: (row as { updated_at?: string | null }).updated_at ?? null };
  });

/** Full visit history for the Visits tab: scheduled window vs actual
 * start/completion so "estimated" and "actually happened" never blur. */
export const listClientVisitHistory = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({ clientId: z.string().uuid(), limit: z.number().int().min(1).max(200).optional() })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    await requirePermission(supabase, context.userId, "view_client_directory");
    const select =
      "id, subscription_id, property_id, scheduled_on, status, created_at, assigned_staff_id, started_at, completed_at, start_time, eta_start, eta_end, skip_reason_code, skip_reason, rescheduled_from, is_deepclean, duration_min, groom_summary, client_package_id, updated_at, properties(street, earliest_service_time, latest_service_time), subscriptions(earliest_time, latest_time), staff:assigned_staff_id(display_name)";
    const limit = data.limit ?? 100;
    const today = new Date().toISOString().slice(0, 10);
    // Two windows so a heavily scheduled client (many future visits) can't
    // push real history out of a single desc-ordered page: the EARLIEST
    // upcoming visits (next-visit math needs the minimum) plus the LATEST
    // past ones.
    const [upcoming, past] = await Promise.all([
      supabase
        .from("visits")
        .select(select)
        .eq("client_id", data.clientId)
        .gte("scheduled_on", today)
        .order("scheduled_on", { ascending: true })
        .limit(limit),
      supabase
        .from("visits")
        .select(select)
        .eq("client_id", data.clientId)
        .lt("scheduled_on", today)
        .order("scheduled_on", { ascending: false })
        .limit(limit),
    ]);
    if (upcoming.error) throw readRefused(upcoming.error, "listClientVisitHistory");
    if (past.error) throw readRefused(past.error, "listClientVisitHistory");
    const rows = [...(upcoming.data ?? []), ...(past.data ?? [])].sort((a: any, b: any) =>
      a.scheduled_on < b.scheduled_on ? 1 : a.scheduled_on > b.scheduled_on ? -1 : 0,
    );
    return { visits: rows };
  });

/** Every dog across the client's properties, for the detail page. */
export const listDogsForClient = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ clientId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    await requirePermission(supabase, context.userId, "view_client_directory");
    const { data: props, error: pErr } = await supabase
      .from("properties")
      .select("id, street")
      .eq("client_id", data.clientId);
    if (pErr) throw readRefused(pErr, "listDogsForClient");
    const ids = (props ?? []).map((p) => p.id);
    if (!ids.length) return { dogs: [] };
    const { data: dogs, error } = await supabase
      .from("dogs")
      .select(
        "id, property_id, name, breed, weight_class, coat_type, weight_lb, temperament, notes, active, unit_id, dna_status, species, species_note, vet_clinic_name, vet_clinic_phone, muzzle_required, bite_history, senior_or_medical, handling_notes",
      )
      .in("property_id", ids)
      .order("name");
    if (error) throw readRefused(error, "listDogsForClient");
    const streetById = new Map((props ?? []).map((p) => [p.id, p.street]));
    return {
      dogs: (dogs ?? []).map((d) => ({
        ...d,
        property_street: streetById.get(d.property_id) ?? "",
      })),
    };
  });

/**
 * Rotate a client's portal token, invalidating the old link and every device
 * session minted from it (finding #4). Use when a client reports their link
 * may have leaked.
 */
export const regeneratePortalLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => getClientSchema.parse(data))
  .handler(async ({ data, context }) => {
    await requirePermission(context.supabase, context.userId, "manage_settings");
    const { data: newToken, error } = await context.supabase.rpc("regenerate_portal_token" as any, {
      _client_id: data.clientId,
    });
    if (error) throw writeRefused(error, "regeneratePortalLink");
    try {
      const { data: c } = await context.supabase
        .from("clients")
        .select("organization_id")
        .eq("id", data.clientId)
        .single();
      if (c) {
        const { logActivity } = await import("@/lib/activity.server");
        await logActivity(context.supabase, {
          orgId: c.organization_id,
          clientId: data.clientId,
          actorUserId: context.userId,
          kind: "portal.link_regenerated",
          summary: "Regenerated the client portal link (old link invalidated)",
        });
      }
    } catch {}
    return { portalToken: newToken as string };
  });

/**
 * Send the welcome email (and portal link) to an existing client, on a
 * person's click. Since the wizard stopped sending it unasked (onboarding
 * audit 2026-11-09, D4), this is how a client created without it gets their
 * invite later. Same template, same portal link, and the same refusals as
 * every other send: the owner's Welcome toggle in Settings, the client's
 * email opt-out and the suppression list all still apply (enqueueAppEmail).
 * A manual send, so an imported client's comms hold does not stop it.
 */
export const sendClientWelcomeEmail = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => getClientSchema.parse(data))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { orgId } = await requirePermission(supabase, userId, "message_clients");
    const { data: c, error } = await supabase
      .from("clients")
      .select("id, organization_id, primary_email, portal_token")
      .eq("id", data.clientId)
      .maybeSingle();
    if (error) throw writeRefused(error, "sendClientWelcomeEmail");
    if (!c || c.organization_id !== orgId) throw new Error("That client was not found.");
    const recipient = (c.primary_email as string | null)?.trim() || null;
    if (!recipient) throw new Error("This client has no email address.");

    const { buildPortalLink } = await import("@/lib/portal-links.server");
    const { enqueueAppEmail } = await import("@/lib/email/enqueue.server");
    const link = (await buildPortalLink(orgId, c.portal_token as string | null)) ?? null;
    const sent = await enqueueAppEmail({
      organizationId: orgId,
      clientId: data.clientId,
      templateName: "welcome",
      notifyKey: "notify_email_welcome",
      requireProvider: true,
      manual: true,
      templateData: { portalUrl: link ?? undefined },
    });
    let statusHandle: string | null = null;
    if (sent.ok && sent.messageId) {
      const { signEmailStatusHandle } = await import("@/lib/email/status-handle.server");
      statusHandle = signEmailStatusHandle(
        orgId,
        { kind: "client", id: data.clientId },
        sent.messageId,
      );
      const { logActivity } = await import("@/lib/activity.server");
      await logActivity(supabase, {
        orgId,
        clientId: data.clientId,
        actorUserId: userId,
        kind: "client.welcome_sent",
        summary: `Sent the welcome email to ${recipient}`,
      });
    }
    return {
      ok: sent.ok,
      reason: sent.reason ?? null,
      statusHandle,
      recipient,
      link,
    };
  });

/**
 * Read (mint) a one-time verification code for a client, so the office can
 * read it aloud when a client can't receive SMS/email. This is a sensitive
 * account-takeover-adjacent action (it hands out a valid sign-in code), so it
 * is (G2/I7):
 *   - permission-gated SERVER-SIDE to owner/office_manager (reveal_signin_code)
 *     — a dispatcher or tech token is rejected by the API, not just hidden;
 *   - the UI additionally requires an explicit click-through confirmation;
 *   - every reveal is written to the client's Activity with the actor.
 * Never exposed to the portal itself.
 */
export const readPortalVerificationCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => getClientSchema.parse(data))
  .handler(async ({ data, context }) => {
    const { orgId } = await requirePermission(
      context.supabase,
      context.userId,
      "reveal_signin_code",
    );
    // Confirm the client is in the caller's org before touching it via admin.
    const { data: client } = await context.supabase
      .from("clients")
      .select("id, display_name")
      .eq("id", data.clientId)
      .eq("organization_id", orgId)
      .maybeSingle();
    if (!client) throw new Error("Client not found");
    // Stored codes are hashed, so we can't reveal an existing one — mint a
    // fresh single-use code the office reads aloud and the client enters.
    const { issueOfficeReadCode } = await import("@/lib/portal-auth.server");
    const result = await issueOfficeReadCode(data.clientId);
    // G2/I7: EVERY reveal must be auditable. Unlike ordinary best-effort
    // activity, this is a security event — if the audit row can't be written we
    // do NOT return the code (the minted code goes unused and expires). Write
    // the row directly so an insert failure surfaces instead of being swallowed.
    const { data: staffRow } = await context.supabase
      .from("staff")
      .select("display_name")
      .eq("user_id", context.userId)
      .maybeSingle();
    const { error: auditErr } = await context.supabase.from("activity_log").insert({
      organization_id: orgId,
      client_id: data.clientId,
      actor_user_id: context.userId,
      actor_label: (staffRow as { display_name?: string } | null)?.display_name ?? null,
      kind: "portal.signin_code_revealed",
      summary: `Read a one-time portal sign-in code aloud for ${(client as any).display_name ?? "the client"}`,
      meta: {},
    });
    if (auditErr) {
      throw new Error("Couldn't record the sign-in code reveal to the activity log. Try again.");
    }
    return result;
  });

/**
 * Open a client's portal as a read-only preview, on the caller's own
 * browser. "Open portal" used to drop the owner on a sign-in screen that
 * sends a code to the CUSTOMER'S phone; the only way past was to reveal an
 * office-read code and sign in as the customer with every button live.
 *
 * Gated like the rest of the client's money (the portal shows invoices and
 * the card on file): owner and office manager. The session it mints is an
 * hour long and read-only in the server (requirePortalSession), and each
 * preview is written to the client's Activity with the name of whoever
 * opened it, before the session exists.
 */
export const previewClientPortal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => getClientSchema.parse(data))
  .handler(async ({ data, context }) => {
    const { orgId } = await requirePermission(
      context.supabase,
      context.userId,
      "manage_client_billing",
    );
    const { data: client } = await context.supabase
      .from("clients")
      .select("id, display_name")
      .eq("id", data.clientId)
      .eq("organization_id", orgId)
      .maybeSingle();
    if (!client) throw new Error("Client not found");

    const { data: staffRow } = await context.supabase
      .from("staff")
      .select("display_name")
      .eq("user_id", context.userId)
      .maybeSingle();
    const { error: auditErr } = await context.supabase.from("activity_log").insert({
      organization_id: orgId,
      client_id: data.clientId,
      actor_user_id: context.userId,
      actor_label: (staffRow as { display_name?: string } | null)?.display_name ?? null,
      kind: "portal.previewed",
      summary: `Previewed ${(client as { display_name?: string }).display_name ?? "the client"}'s portal`,
      meta: {},
    });
    if (auditErr) throw new Error("Couldn't record the preview in the activity log. Try again.");

    const { startPortalPreview } = await import("@/lib/portal-auth.server");
    await startPortalPreview(data.clientId, context.userId);
    return { ok: true };
  });

/**
 * The portal sign-in channels we can actually deliver a code to for this
 * client, so staff copy ("code texted to …") matches what the portal really
 * offers (G2 channel mismatch: SMS is only offered when Twilio is configured).
 * Directory-gated (same visibility as the client record).
 */
export const getClientPortalChannels = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => getClientSchema.parse(data))
  .handler(async ({ data, context }) => {
    const { orgId } = await requirePermission(
      context.supabase,
      context.userId,
      "view_client_directory",
    );
    const { data: client } = await context.supabase
      .from("clients")
      .select("portal_token")
      .eq("id", data.clientId)
      .eq("organization_id", orgId)
      .maybeSingle();
    if (!client) throw new Error("Client not found");
    const token = (client as any).portal_token as string | null;
    if (!token) return { channels: [] as Array<"sms" | "email">, emailOff: false };
    const { portalContactChannels } = await import("@/lib/portal-auth.server");
    const { emailProviderConfigured } = await import("@/lib/email/provider.server");
    const contact = await portalContactChannels(token);
    // The portal emails a code only through the provider, and refuses to with
    // none. So "emailed to" is not said when there is no provider: the panel
    // says "not emailed" and points at the link instead (#612).
    const emailOff = !emailProviderConfigured();
    const channels = (contact?.channels ?? [])
      .map((c) => c.channel)
      .filter((c) => !(c === "email" && emailOff));
    return { channels, emailOff };
  });

// ---------- Internal quote (for authenticated onboarding wizard) ----------

const internalQuoteSchema = z.object({
  postalCode: z.string().trim().min(3).max(12),
  accountType: z.enum(["residential", "commercial"]).optional(),
  dogCount: z.coerce.number().int().min(1).max(20),
  frequency: z.enum(["weekly", "biweekly", "twice_weekly", "monthly"]),
  boundaryAreaSqm: z.number().positive().max(1_000_000).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  // A commercial account is priced by its units and waste stations, not its
  // dogs (computeCommercialZonePrice). Ignored for residential.
  unitCount: z.coerce.number().int().min(0).max(100_000).optional(),
  stationCount: z.coerce.number().int().min(0).max(200).optional(),
  // #860: the pet-waste service whose standard price applies outside a zone
  // override. Only ever looked up among the caller's own business's services.
  serviceId: z.string().uuid().optional(),
});

export const getInternalQuote = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => internalQuoteSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const orgId = await resolveOrgId(supabase, userId);
    const { internalQuote } = await import("@/lib/internal-quote.server");
    return internalQuote(supabase, orgId, data);
  });

// ---------- Composite onboarding: client + property + dogs + subscription ----------

const onboardSchema = z.object({
  // client
  displayName: z.string().min(1).max(200),
  accountType: z.enum(["residential", "commercial"]),
  primaryEmail: z.string().email().or(z.literal("")).optional(),
  primaryPhone: z.string().max(40).optional(),
  // The welcome email (and portal link) to primaryEmail. OPT-IN: absent or
  // false sends nothing. It used to go to every new client with an email, so
  // the first client typed in during setup -- often a real customer, or the
  // owner trying the form -- was emailed with no warning (onboarding audit
  // 2026-11-09, D4). The wizard shows the subject and the recipient beside
  // an unchecked box; only ticking it sends.
  sendWelcome: z.boolean().optional(),
  // property
  street: z.string().min(1).max(200),
  city: z.string().min(1).max(120),
  region: z.string().max(120).optional(),
  postalCode: z.string().min(1).max(20),
  // The pin the wizard already has: the address picker's match, or the Yard
  // step's lookup that the boundary was drawn on. See the handler.
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  gateCode: z.string().max(60).optional(),
  parkingNotes: z.string().max(1000).optional(),
  // properties.access_notes, the line the tech reads under Access. The
  // wizard prefills it from a lead's "Gate code or access notes" (#657);
  // 500 is the column's own constraint on leads and signups.
  accessNotes: z.string().max(500).optional(),
  yardSize: z.enum(["small", "medium", "large", "xlarge"]).optional(),
  hazardNotes: z.string().max(1000).optional(),
  visitContactName: z.string().max(120).optional(),
  visitContactPhone: z.string().max(30).optional(),
  visitContactEmail: z.string().email().max(200).optional().or(z.literal("")),
  hazards: z
    .object({
      doNotEnterIfDogOut: z.boolean().optional(),
      aggressiveDog: z.boolean().optional(),
      escapeRisk: z.boolean().optional(),
      invisibleFence: z.boolean().optional(),
      dogInYardDuringService: z.boolean().optional(),
      beesWasps: z.boolean().optional(),
      sharpObjects: z.boolean().optional(),
      slipperySurfaces: z.boolean().optional(),
    })
    .optional(),
  boundary: z
    .object({
      type: z.literal("Polygon"),
      coordinates: z.array(z.array(z.array(z.number()))),
    })
    .optional(),
  boundaryAreaSqm: z.number().positive().max(1_000_000).optional(),
  // A commercial property's waste stations, created as "Station 1".."Station
  // n" so the tech's stop shows them and the plan's per-station price has
  // something to count (#658, F-14). Ignored for residential.
  stationCount: z.number().int().min(0).max(200).optional(),
  // dogs
  dogs: z
    .array(
      z.object({
        name: z.string().min(1).max(80),
        breed: z.string().max(120).optional(),
        weightClass: z.string().max(40).optional(),
        coatType: z.enum(COAT_TYPES).nullable().optional(),
        weightLb: z.number().positive().max(300).multipleOf(0.1).nullable().optional(),
        // The dog_temperament enum's own values. The wizard offered "shy" and
        // "anxious", which the enum has never had, so any dog marked either
        // failed the whole onboarding on the dogs insert.
        temperament: z.enum(["friendly", "nervous", "aggressive", "unknown"]).optional(),
        notes: z.string().max(500).optional(),
      }),
    )
    .max(20)
    .optional(),
  // An internal office note (client_notes, audience "office"): hidden from
  // technicians by RLS. The wizard fills it with what a lead said.
  officeNote: z.string().max(4000).optional(),
  // Set when the wizard was opened from a lead. The lead is checked before
  // anything is created and marked converted, linked to this client, after.
  fromLeadId: z.string().uuid().optional(),
  // The first cleanup, when the office charged one: billed as its own open
  // invoice once the client exists. The price is the office's — prefilled
  // from the owner's first-cleanup pricing and editable in the wizard — and
  // taken only from someone who may bill clients (checked below).
  firstCleanup: z
    .object({
      priceCents: z.number().int().min(1).max(1_000_000),
      description: z.string().trim().min(1).max(300),
    })
    .optional(),
  // subscription (optional — user may skip)
  subscription: z
    .object({
      frequency: z.enum(["weekly", "biweekly", "twice_weekly", "monthly", "one_time"]),
      priceCents: z.number().int().min(0),
      dogCount: z.number().int().min(1).optional(),
      unitCount: z.number().int().min(1).optional(),
      zoneId: z.string().uuid().optional(),
      billingCadence: z.enum(["prepaid", "postpaid"]).optional(),
      preferredWeekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
      /** Which of the business's services the plan is for (the catalog).
       *  Omitted, the database gives the plan the business's default, as
       *  every client before the catalog (tg_subscriptions_service). */
      serviceId: z.string().uuid().optional(),
      /** A walk's days each week (subscriptions.weekdays, 0 = Sunday): one
       *  visit on each, every week. Only with frequency weekly; the set
       *  replaces the preferred day. */
      weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
      /** The first day the service may run, on the org's calendar. Without
       *  it the column defaults to the database's CURRENT_DATE, which is UTC:
       *  a client created on a US evening got a visit that same night, after
       *  the route had finished, with nobody on it. */
      startedOn: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
    })
    .optional(),
});

export const onboardClient = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => onboardSchema.parse(d))
  .handler(async ({ data, context }) => {
    // A residential client is somebody's dogs. Created with none, its plan
    // billed for one and the Summary's first words were "no dog is on file"
    // (onboarding audit 2026-11-09, D2). Refused before anything is read or
    // written; commercial / HOA may still have none. lib/new-client-dogs.
    if (needsANamedDog(data.accountType, data.dogs)) {
      throw new Error(SERVER_NEEDS_A_NAMED_DOG);
    }
    const { supabase, userId } = context;
    const orgId = await resolveOrgId(supabase, userId);

    // Billing a first cleanup is billing. Refused before anything is written,
    // so a person who may add clients but not bill them is told now rather
    // than after a client exists with half of what they asked for.
    if (data.firstCleanup) {
      await requirePermission(supabase, userId, "manage_client_billing");
    }

    // A plan is booking (#728). Someone who sets prices types any price, as
    // before. Anyone else who books (a dispatcher) books the plan at the set
    // price the server works out here from the business's own zones and
    // services, the price the wizard showed; a different price, or billing in
    // advance, is refused BEFORE anything is written, never quietly replaced.
    // The subscriptions write policy stays manage_pricing, so that plan is
    // written as the service role, onto the client and property this request
    // has just created in the caller's own business.
    let planAtSetPrice: { cents: number; zoneId: string | null } | null = null;
    if (data.subscription) {
      const caller = await requirePermission(supabase, userId, "booking");
      if (caller.orgId !== orgId) throw new Error("Not authorized");
      const { hasPermission } = await import("@/lib/permissions");
      if (!hasPermission(caller.role, "manage_pricing", caller.overrides)) {
        const s = data.subscription;
        const { PLAN_CADENCE_IS_BILLING, planSetPriceCents } =
          await import("@/lib/plan-set-price.server");
        const { priceOverrideRefusal } = await import("@/lib/booking-price.server");
        if (
          (s.billingCadence ?? "postpaid") !== "postpaid" &&
          !hasPermission(caller.role, "manage_client_billing", caller.overrides)
        )
          throw new Error(PLAN_CADENCE_IS_BILLING);
        const isRes = data.accountType === "residential";
        const set = await planSetPriceCents(supabase, {
          orgId,
          accountType: data.accountType,
          frequency: s.frequency,
          serviceId: s.serviceId ?? null,
          postalCode: data.postalCode,
          latitude: data.latitude,
          longitude: data.longitude,
          boundaryAreaSqm: data.boundaryAreaSqm,
          dogCount: isRes ? (s.dogCount ?? Math.max(1, data.dogs?.length ?? 1)) : 1,
          unitCount: isRes ? undefined : (s.unitCount ?? 1),
          stationCount: isRes ? undefined : (data.stationCount ?? 0),
        });
        if (set.cents == null) throw new Error(set.reason);
        if (s.priceCents !== set.cents) throw new Error(priceOverrideRefusal(set.cents));
        // The zone is the quote's, not one the browser names.
        if (s.zoneId && set.zoneId && s.zoneId !== set.zoneId)
          throw new Error(priceOverrideRefusal(set.cents));
        planAtSetPrice = { cents: set.cents, zoneId: set.zoneId };
      }
    }

    // 0) the lead this client is converted from, if any. Checked BEFORE the
    // client exists: a lead that is already a client is refused here, not
    // discovered after a duplicate household has been written.
    const leadConversion = data.fromLeadId ? await import("@/lib/lead-conversion.server") : null;
    let fromLead: { id: string } | null = null;
    if (data.fromLeadId && leadConversion) {
      const caller = await requirePermission(supabase, userId, "manage_leads");
      if (caller.orgId !== orgId) throw new Error("That lead was not found.");
      const lead = await leadConversion.loadLeadForConversion(supabase, orgId, data.fromLeadId);
      leadConversion.assertConvertible(lead);
      fromLead = { id: lead.id };
    }

    // 1) client
    //
    // "Bill after each visit" is what the form calls a postpaid plan, so the
    // client is billed that way: billing_frequency 'after_each_visit', which
    // invoices each visit when it is completed (#859). It defaulted to
    // 'monthly', so the label's promise waited for the end of the month. The
    // cadence is the one the plan is written with below: a caller who does
    // not set prices always writes a postpaid plan.
    const { billingFrequencyForNewClient } = await import("@/lib/visit-invoicing");
    const billingFrequency = billingFrequencyForNewClient(
      data.subscription
        ? planAtSetPrice
          ? "postpaid"
          : (data.subscription.billingCadence ?? "postpaid")
        : null,
    );
    const { data: cRow, error: cErr } = await supabase
      .from("clients")
      .insert({
        organization_id: orgId,
        display_name: data.displayName,
        account_type: data.accountType,
        primary_email: data.primaryEmail || null,
        primary_phone: data.primaryPhone || null,
        ...(billingFrequency ? { billing_frequency: billingFrequency } : {}),
      })
      .select("id, portal_token")
      .single();
    if (cErr) throw writeRefused(cErr, "onboardClient");
    const clientId = cRow.id as string;

    // All-or-nothing for the RECORD. The four writes below are separate
    // statements, and a failure after this point used to leave a client with
    // a property and no dogs or service in the list -- and every retry made
    // another one (found by a first-time-owner persona test, 2026-09-27).
    // Deleting the client cascades to its property, dogs and subscription.
    // Side effects after the subscription (visit generation, activity, the
    // welcome email) are not undone: by then the record is complete.
    const undoClient = async () => {
      await supabase.from("clients").delete().eq("id", clientId);
    };

    // 2) property (best-effort geocode)
    //
    // The wizard's own pin wins. It is the address picker's match -- Google
    // Places, house-level, when the key is configured -- or the point the
    // Yard step showed and the boundary was drawn on. This used to throw it
    // away and ask Nominatim again, which on 2026-08-26 matched a house for
    // two of six ordinary US addresses and missed two entirely: so the most
    // common way to add a customer could store a street centroid, or NO
    // location, for an address the screen had just pinned exactly. The
    // routing trials showed what a stop with no location costs a route.
    // createProperty / updateProperty already prefer provider coordinates;
    // this is the same rule on the path most customers arrive by.
    const pinned = data.latitude != null && data.longitude != null;
    let latitude: number | null = pinned ? data.latitude! : null;
    let longitude: number | null = pinned ? data.longitude! : null;
    if (!pinned) {
      try {
        const { geocodeAddress } = await import("./geocode.server");
        const geo = await geocodeAddress({
          street: data.street,
          city: data.city,
          region: data.region,
          postal_code: data.postalCode,
        });
        latitude = geo?.latitude ?? null;
        longitude = geo?.longitude ?? null;
      } catch {}
    }

    // Zone detection must run on EVERY property creation path, not just the
    // client-detail drawer (QA follow-up 1.1: wizard-created properties had
    // no zone even when a ZIP-covered zone existed).
    const { detectZoneId } = await import("@/lib/properties.functions");
    const autoZoneId = await detectZoneId(supabase, orgId, {
      postalCode: data.postalCode,
      point: latitude != null && longitude != null ? { lat: latitude, lng: longitude } : null,
      accountType: data.accountType,
    });

    const hz = data.hazards ?? {};
    const commercialUnits =
      data.accountType === "commercial" && data.subscription?.unitCount
        ? data.subscription.unitCount
        : null;
    const { data: pRow, error: pErr } = await supabase
      .from("properties")
      .insert({
        client_id: clientId,
        organization_id: orgId,
        street: data.street,
        city: data.city,
        region: data.region || null,
        postal_code: data.postalCode,
        gate_code: data.gateCode || null,
        parking_notes: data.parkingNotes || null,
        access_notes: data.accessNotes?.trim() || null,
        address_source: "manual",
        auto_zone_id: autoZoneId,
        zone_id: autoZoneId,
        yard_size: data.yardSize ?? null,
        visit_contact_name: data.visitContactName || null,
        visit_contact_phone: data.visitContactPhone || null,
        visit_contact_email: data.visitContactEmail || null,
        do_not_enter_if_dog_out: !!hz.doNotEnterIfDogOut,
        aggressive_dog: !!hz.aggressiveDog,
        escape_risk: !!hz.escapeRisk,
        invisible_fence: !!hz.invisibleFence,
        dog_in_yard_during_service: !!hz.dogInYardDuringService,
        bees_wasps: !!hz.beesWasps,
        sharp_objects: !!hz.sharpObjects,
        slippery_surfaces: !!hz.slipperySurfaces,
        hazard_notes: data.hazardNotes || null,
        latitude,
        longitude,
        boundary: (data.boundary as any) ?? null,
        boundary_area_sqm: data.boundaryAreaSqm ?? null,
        // The property's own account type, which the tech's stop reads to
        // show the stations (my-day hasStations). It was left NULL here, so a
        // commercial client added through the wizard showed none (#658, F-14).
        account_type: data.accountType,
        // The property's total units are the one count a later edit reprices
        // a commercial plan from (updateProperty); the plan's is the same.
        ...(commercialUnits != null ? { has_units: true, total_units: commercialUnits } : {}),
      })
      .select("id")
      .single();
    if (pErr) {
      await undoClient();
      throw writeRefused(pErr, "onboardClient");
    }
    const propertyId = pRow.id as string;

    // 2b) a commercial property's waste stations. Only the stations: a
    // service log is written when a tech services one, never here.
    const stationCount = data.accountType === "commercial" ? (data.stationCount ?? 0) : 0;
    if (stationCount > 0) {
      const { error: wsErr } = await supabase.from("waste_stations").insert(
        Array.from({ length: stationCount }, (_, i) => ({
          organization_id: orgId,
          client_id: clientId,
          property_id: propertyId,
          label: `Station ${i + 1}`,
          station_number: i + 1,
          sort_order: i + 1,
          active: true,
        })) as any,
      );
      if (wsErr) {
        await undoClient();
        throw writeRefused(wsErr, "onboardClient");
      }
    }

    // 3) dogs
    if (data.dogs?.length) {
      const rows = data.dogs.map((d) => ({
        organization_id: orgId,
        property_id: propertyId,
        name: d.name,
        breed: storedDogBreed(d.breed),
        weight_class: d.weightClass || null,
        coat_type: d.coatType ?? null,
        weight_lb: d.weightLb ?? null,
        temperament: (d.temperament ?? "unknown") as any,
        notes: d.notes || null,
      }));
      const { error: dErr } = await supabase.from("dogs").insert(rows);
      if (dErr) {
        await undoClient();
        throw writeRefused(dErr, "onboardClient");
      }
    }

    // 4) subscription
    let firstVisitOn: string | null = null;
    let soloOwner: { assigned: number; putOnRoutes: boolean } | null = null;
    if (data.subscription) {
      // At the set price (#728): the price and zone the server worked out
      // above, never the browser's.
      const s = planAtSetPrice
        ? {
            ...data.subscription,
            priceCents: planAtSetPrice.cents,
            zoneId: planAtSetPrice.zoneId ?? undefined,
            billingCadence: "postpaid" as const,
          }
        : data.subscription;
      const isRes = data.accountType === "residential";
      if (s.startedOn) {
        const { data: orgRow } = await supabase
          .from("organizations")
          .select("timezone")
          .eq("id", orgId)
          .maybeSingle();
        const { orgToday, DEFAULT_ORG_TIMEZONE } = await import("@/lib/org-day");
        if (s.startedOn < orgToday(orgRow?.timezone || DEFAULT_ORG_TIMEZONE)) {
          await undoClient();
          throw new Error("The first visit can't be in the past.");
        }
      }
      // A weekday set rides on 'weekly' (subscriptions_weekdays_are_weekly)
      // and is the whole schedule, so the preferred day is left empty beside it.
      const { normalizeWeekdays } = await import("@/lib/weekday-set");
      const weekdays =
        s.frequency === "weekly" && s.weekdays?.length ? normalizeWeekdays(s.weekdays) : null;
      const planRow = {
        organization_id: orgId,
        client_id: clientId,
        property_id: propertyId,
        account_type: data.accountType,
        frequency: s.frequency,
        price_cents: s.priceCents,
        dog_count: isRes ? (s.dogCount ?? data.dogs?.length ?? 1) : null,
        unit_count: !isRes ? (s.unitCount ?? 1) : null,
        // The zone the wizard quoted from; for a commercial plan with no
        // quote, the zone the property is in, so the plan is not saved
        // zoneless and flagged "No pricing zone recorded" (#658, R2-21).
        zone_id: s.zoneId ?? (!isRes ? autoZoneId : null),
        billing_cadence: s.billingCadence ?? "postpaid",
        preferred_weekdays: !weekdays && s.preferredWeekdays?.length ? s.preferredWeekdays : null,
        ...(s.startedOn ? { started_on: s.startedOn } : {}),
        ...(s.serviceId ? { service_id: s.serviceId } : {}),
        ...(weekdays ? { weekdays } : {}),
      };
      // A plan at the set price is written past the pricing policy, as the
      // service role, by insertPlanAtSetPrice, which re-checks that the
      // client and property written above are the caller's business's.
      // Anyone who sets prices writes it with their own key, as before.
      const { data: subRow, error: sErr } = planAtSetPrice
        ? await (await import("@/lib/plan-set-price.server")).insertPlanAtSetPrice(planRow)
        : await supabase.from("subscriptions").insert(planRow).select("id").single();
      if (sErr) {
        await undoClient();
        throw writeRefused(sErr, "onboardClient");
      }

      // An active service must have visits (QA follow-up 1.6): generate the
      // schedule immediately instead of waiting for the nightly job.
      const { generateVisitHorizon } = await import("@/lib/visit-generation.server");
      await generateVisitHorizon(supabase, orgId);

      // The owner is told when the first visit actually is, which is not
      // always the day they picked: generation moves it to the next work day
      // or preferred weekday.
      const { data: first } = await supabase
        .from("visits")
        .select("scheduled_on")
        .eq("subscription_id", subRow!.id)
        .order("scheduled_on")
        .limit(1)
        .maybeSingle();
      firstVisitOn = first?.scheduled_on ?? null;

      // D13: in a business whose only person is the owner saving this, the
      // visits are theirs; there is nobody else they could go to.
      const { giveSoloOwnerThePlan } = await import("@/lib/solo-owner-route.server");
      soloOwner = await giveSoloOwnerThePlan(supabase, {
        orgId,
        userId,
        subscriptionId: subRow!.id,
      });
    }

    // 5) office note. The client and everything under it already exist, so a
    // failure here is reported rather than thrown: throwing would tell the
    // owner the save failed and invite a second, duplicate client.
    let officeNoteSaved = true;
    if (data.officeNote?.trim()) {
      const { error: nErr } = await supabase.from("client_notes").insert({
        organization_id: orgId,
        client_id: clientId,
        audience: "office",
        body: data.officeNote.trim(),
        pinned: false,
        created_by: userId,
      });
      if (nErr) {
        console.error("office note on new client failed", errorTag(nErr));
        officeNoteSaved = false;
      }
    }

    // 6) the lead, linked to the client it became. Same reasoning as the note.
    const leadLinked =
      fromLead && leadConversion
        ? await leadConversion.markLeadConverted(supabase, fromLead.id, clientId)
        : null;

    // 7) the first cleanup, as a one-time line on its own invoice. Same shape
    // as a quote's one-time charges (invoiceQuoteOneTimeCharges), through the
    // same helper, and reported rather than thrown for the same reason as the
    // note: the client exists, and a thrown error invites a duplicate.
    let firstCleanupInvoiced: boolean | null = null;
    if (data.firstCleanup) {
      try {
        const { insertManualInvoice } = await import("@/lib/manual-invoice.server");
        await insertManualInvoice(supabase, {
          orgId,
          userId,
          clientId,
          items: [
            {
              description: data.firstCleanup.description,
              amountCents: data.firstCleanup.priceCents,
              quantity: 1,
              unitAmountCents: data.firstCleanup.priceCents,
            },
          ],
          notes: "First cleanup",
          activityLabel: "first-cleanup invoice",
        });
        firstCleanupInvoiced = true;
      } catch (e) {
        console.error("first-cleanup invoice on new client failed", e);
        firstCleanupInvoiced = false;
      }
    }

    {
      const { logActivity } = await import("@/lib/activity.server");
      await logActivity(supabase, {
        orgId,
        clientId,
        propertyId,
        actorUserId: userId,
        kind: "client.created",
        summary: `Created client ${data.displayName}${fromLead ? " from a lead" : ""} with property ${data.street}, ${data.city}`,
        meta: fromLead ? { leadId: fromLead.id } : undefined,
      });
    }

    // welcome email (best-effort). Reported back, so the owner is told it went
    // rather than finding out from the customer. "Went" means the provider
    // took it (#612): queued is not sent, so the page polls welcomeStatusHandle,
    // and with no provider nothing is queued and the page says "not sent" and
    // hands over the portal link instead.
    let welcomeEmailed = false;
    let welcomeStatusHandle: string | null = null;
    let welcomeTurnedOff = false;
    let welcomeLink: string | null = null;
    if (shouldSendWelcome(data)) {
      try {
        const { buildPortalLink } = await import("@/lib/portal-links.server");
        const { enqueueAppEmail } = await import("@/lib/email/enqueue.server");
        welcomeLink = (await buildPortalLink(orgId, cRow.portal_token as string | null)) ?? null;
        const sent = await enqueueAppEmail({
          organizationId: orgId,
          clientId,
          templateName: "welcome",
          notifyKey: "notify_email_welcome",
          idempotencyKey: `welcome-${clientId}`,
          requireProvider: true,
          templateData: {
            portalUrl: welcomeLink ?? undefined,
          },
        });
        welcomeEmailed = sent.ok;
        // The owner turned welcome emails off: nothing to report as missing.
        welcomeTurnedOff = sent.reason === "org_toggle_off";
        if (sent.ok && sent.messageId) {
          const { signEmailStatusHandle } = await import("@/lib/email/status-handle.server");
          welcomeStatusHandle = signEmailStatusHandle(
            orgId,
            { kind: "client", id: clientId },
            sent.messageId,
          );
        }
      } catch (e) {
        console.error("welcome email failed", errorTag(e));
      }
    }

    return {
      id: clientId,
      firstVisitOn,
      welcomeEmailed,
      welcomeStatusHandle,
      welcomeTurnedOff,
      welcomeLink,
      welcomeRequested: shouldSendWelcome(data),
      officeNoteSaved,
      leadLinked,
      firstCleanupInvoiced,
      // How many of the plan's visits went to the owner because nobody else
      // is in the business, and whether that put them on routes (D13).
      soloOwnerAssigned: soloOwner?.assigned ?? 0,
      soloOwnerPutOnRoutes: soloOwner?.putOnRoutes ?? false,
    };
  });

/** Header overflow action (QA follow-up 4.2): delete a client only when
 * nothing references them; anything else archives instead. */
export const deleteClientIfNoHistory = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ clientId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    await requirePermission(supabase, userId, "manage_settings");
    const { data: client, error: cErr } = await supabase
      .from("clients")
      .select("id, organization_id, display_name")
      .eq("id", data.clientId)
      .single();
    if (cErr) throw writeRefused(cErr, "deleteClientIfNoHistory");

    // Every guard query MUST surface its error: a failed count reads as 0
    // and would bypass the history check, cascade-deleting real visit and
    // service history (QA: visits/subscriptions are ON DELETE CASCADE).
    const guards = await Promise.all([
      supabase
        .from("visits")
        .select("id", { count: "exact", head: true })
        .eq("client_id", data.clientId),
      supabase
        .from("invoices")
        .select("id", { count: "exact", head: true })
        .eq("client_id", data.clientId),
      supabase
        .from("subscriptions")
        .select("id", { count: "exact", head: true })
        .eq("client_id", data.clientId),
      supabase
        .from("properties")
        .select("id", { count: "exact", head: true })
        .eq("client_id", data.clientId),
    ]);
    for (const g of guards) if (g.error) throw writeRefused(g.error, "deleteClientIfNoHistory");
    const [
      { count: visitCount },
      { count: invoiceCount },
      { count: subCount },
      { count: propCount },
    ] = guards;
    if ((visitCount ?? 0) > 0 || (invoiceCount ?? 0) > 0 || (subCount ?? 0) > 0)
      throw new Error("This client has history. Mark them inactive instead of deleting.");

    // A signed agreement is history too, and the database keeps it. Asked
    // before anything below is deleted. Not a head count: that loses the error
    // code that says the table is not there yet.
    const signed = await (supabase as any)
      .from("agreement_signatures")
      .select("id")
      .eq("client_id", data.clientId)
      .limit(1);
    if (signed.error && !agreementsNotSetUp(signed.error))
      throw writeRefused(signed.error, "deleteClientIfNoHistory");
    if (signed.data?.length)
      throw new Error("This client has history. Mark them inactive instead of deleting.");

    if ((propCount ?? 0) > 0) {
      const { data: props, error: listErr } = await supabase
        .from("properties")
        .select("id")
        .eq("client_id", data.clientId);
      if (listErr) throw writeRefused(listErr, "deleteClientIfNoHistory");
      for (const pr of props ?? []) {
        const dDel = await supabase.from("dogs").delete().eq("property_id", pr.id);
        if (dDel.error) throw writeRefused(dDel.error, "deleteClientIfNoHistory");
        const wDel = await supabase.from("waste_stations").delete().eq("property_id", pr.id);
        if (wDel.error) throw writeRefused(wDel.error, "deleteClientIfNoHistory");
      }
      const { error: pDelErr } = await supabase
        .from("properties")
        .delete()
        .eq("client_id", data.clientId);
      if (pDelErr) throw writeRefused(pDelErr, "deleteClientIfNoHistory");
    }
    const nDel = await supabase.from("client_notes").delete().eq("client_id", data.clientId);
    if (nDel.error) throw writeRefused(nDel.error, "deleteClientIfNoHistory");
    const { error } = await supabase.from("clients").delete().eq("id", data.clientId);
    if (error) throw writeRefused(error, "deleteClientIfNoHistory");

    const { logActivity } = await import("@/lib/activity.server");
    await logActivity(supabase, {
      orgId: client.organization_id,
      actorUserId: userId,
      kind: "client.deleted",
      summary: `Deleted client ${client.display_name} (no history)`,
    });
    return { ok: true };
  });

// ── Vacation holds (QA round 8) ─────────────────────────────────────────────
// A hold is a date range during which the client gets no visits: creating one
// removes already-scheduled visits in the range (DB trigger) and
// generate_visits_core skips dates inside a hold. RLS: org members read,
// office roles (can_write_org) write.

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export const listClientHolds = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ clientId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    await requirePermission(supabase, userId, "view_client_directory");
    const { data: rows, error } = await (supabase as any)
      .from("client_holds")
      .select("id, client_id, starts_on, ends_on, reason, created_at")
      .eq("client_id", data.clientId)
      .order("starts_on", { ascending: false });
    if (error) throw readRefused(error, "listClientHolds");
    return { holds: rows ?? [] };
  });

export const createClientHold = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        clientId: z.string().uuid(),
        startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        endsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        reason: z.string().max(500).optional(),
      })
      .refine((v) => v.endsOn >= v.startsOn, { message: "The hold must end on or after it starts" })
      // A vacation hold longer than a year is a data-entry error (the sheet saw
      // a 2026 -> 2028 range accepted). Mirrors tg_client_holds_validate (I11).
      .refine((v) => (Date.parse(v.endsOn) - Date.parse(v.startsOn)) / 86400000 <= 366, {
        message: "A hold cannot be longer than a year",
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const orgId = await resolveOrgId(supabase, userId);

    // The hold's client must belong to the caller's org (a DB trigger also
    // enforces this): otherwise a foreign client id would delete ANOTHER
    // tenant's scheduled visits via the SECURITY DEFINER clearing trigger.
    const { data: holdClient, error: hcErr } = await supabase
      .from("clients")
      .select("organization_id")
      .eq("id", data.clientId)
      .single();
    if (hcErr) throw writeRefused(hcErr, "createClientHold");
    if (holdClient.organization_id !== orgId) throw new Error("Client not found");

    // Count what the hold is about to remove (the DB trigger deletes them on
    // insert) so the activity entry can say so.
    const { count } = await supabase
      .from("visits")
      .select("id", { count: "exact", head: true })
      .eq("client_id", data.clientId)
      .eq("status", "scheduled")
      .gte("scheduled_on", data.startsOn)
      .lte("scheduled_on", data.endsOn);

    const { data: row, error } = await (supabase as any)
      .from("client_holds")
      .insert({
        organization_id: orgId,
        client_id: data.clientId,
        starts_on: data.startsOn,
        ends_on: data.endsOn,
        reason: data.reason?.trim() || null,
        created_by: userId,
      })
      .select("id")
      .single();
    if (error) throw writeRefused(error, "createClientHold");

    const removed = count ?? 0;
    const { logActivity } = await import("@/lib/activity.server");
    await logActivity(supabase, {
      orgId,
      clientId: data.clientId,
      actorUserId: userId,
      kind: "client.hold_created",
      summary:
        `Placed a vacation hold ${data.startsOn} to ${data.endsOn}` +
        (removed ? ` (${removed} scheduled visit${removed === 1 ? "" : "s"} removed)` : "") +
        (data.reason?.trim() ? `: ${data.reason.trim()}` : ""),
      meta: { starts_on: data.startsOn, ends_on: data.endsOn, removed_visits: removed },
    });
    return { id: row!.id as string, removedVisits: removed };
  });

/** End a hold early (or remove one that hasn't started). Visits already
 * removed by the hold are not recreated; use Generate schedule if needed. */
export const endClientHold = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ holdId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const orgId = await resolveOrgId(supabase, userId);
    const { data: hold, error: hErr } = await (supabase as any)
      .from("client_holds")
      .select("id, client_id, starts_on, ends_on")
      .eq("id", data.holdId)
      .single();
    if (hErr) throw writeRefused(hErr, "endClientHold");

    const today = localToday();
    if (hold.ends_on < today) throw new Error("This hold has already ended");

    let summary: string;
    if (hold.starts_on >= today) {
      // Not started yet (or starts today): remove it entirely.
      const { error } = await (supabase as any).from("client_holds").delete().eq("id", data.holdId);
      if (error) throw writeRefused(error, "endClientHold");
      summary = `Removed the vacation hold ${hold.starts_on} to ${hold.ends_on}`;
    } else {
      // In progress: close it as of yesterday so today is serviceable again.
      const y = new Date();
      y.setDate(y.getDate() - 1);
      const yesterday = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, "0")}-${String(y.getDate()).padStart(2, "0")}`;
      const { error } = await (supabase as any)
        .from("client_holds")
        .update({ ends_on: yesterday })
        .eq("id", data.holdId);
      if (error) throw writeRefused(error, "endClientHold");
      summary = `Ended the vacation hold early (was ${hold.starts_on} to ${hold.ends_on})`;
    }

    const { logActivity } = await import("@/lib/activity.server");
    await logActivity(supabase, {
      orgId,
      clientId: hold.client_id,
      actorUserId: userId,
      kind: "client.hold_ended",
      summary,
      meta: { starts_on: hold.starts_on, ends_on: hold.ends_on },
    });
    return { ok: true };
  });

// ── Texting consent ───────────────────────────────────────────────────────
//
// Twilio 30513 rejected toll-free verification because there was no opt-in to
// describe: `sms_opt_out` only ever went true AFTER a STOP reply, so a client
// nobody had asked read as sendable. Consent is now a recorded fact with the
// wording attached — see migration 20260805020000.

/** The exact words a client agrees to, for the caller's business: they name
 *  the business and carry its own Terms and Privacy links (#538). Built in
 *  one place (lib/client-sms-consent) so what the office reads out, what the
 *  portal and the booking link show, and what is stored as evidence cannot
 *  drift apart. A carrier asks for it verbatim. */
export const getClientSmsConsentWording = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const orgId = await resolveOrgId(context.supabase, context.userId);
    const { orgClientSmsConsentWording } = await import("@/lib/client-sms-consent.server");
    return orgClientSmsConsentWording(orgId);
  });

export const recordClientSmsConsent = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ clientId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const orgId = await resolveOrgId(context.supabase, context.userId);
    // Same-org check before the RPC so a uuid from another tenant reads as
    // "not your client" rather than a policy error.
    const { data: who } = await (context.supabase.from("clients") as any)
      .select("id")
      .eq("id", data.clientId)
      .eq("organization_id", orgId)
      .maybeSingle();
    if (!who) throw new Error("That client is not in your organization.");

    const { orgClientSmsConsentWording, sendOptInConfirmation } =
      await import("@/lib/client-sms-consent.server");
    const { text } = await orgClientSmsConsentWording(orgId);
    // 'staff' — recorded on the client's behalf by someone in the office (a
    // verbal yes, read from the script on the client page), which an audit
    // must be able to tell apart from the client ticking a box.
    const { error } = await (context.supabase as any).rpc("record_client_sms_consent", {
      _client_id: data.clientId,
      _text: text,
      _source: "staff",
    });
    if (error) throw writeRefused(error, "recordClientSmsConsent");
    await sendOptInConfirmation(orgId, data.clientId);
    return { ok: true, text };
  });

/** How much of the book can actually be texted. Drives the banner, so the gap
 *  is a number on screen rather than a mystery about why reminders stopped. */
async function loadSmsConsentCoverage(context: ReadContext) {
  const orgId = await resolveOrgId(context.supabase, context.userId);
  const { data, error } = await (context.supabase as any).rpc("sms_consent_coverage", {
    _org_id: orgId,
  });
  if (error) throw readRefused(error, "loadSmsConsentCoverage");
  const row = (data ?? [])[0] ?? { with_phone: 0, consented: 0, opted_out: 0 };
  return {
    withPhone: Number(row.with_phone),
    consented: Number(row.consented),
    optedOut: Number(row.opted_out),
  };
}

export const getSmsConsentCoverage = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => loadSmsConsentCoverage(context));

/** One part of getClientsFirstLoad: the answer, or why that part failed. */
export type FirstLoadPart<T> = { ok: true; data: T } | { ok: false; error: string };

const firstLoadSchema = z.object({
  page: clientsPageSchema.optional(),
  summary: z.boolean().optional(),
  coverage: z.boolean().optional(),
});
export type FirstLoadAsk = z.infer<typeof firstLoadSchema>;

/**
 * What /clients asks for on a cold load, in one request (#900): a page of
 * clients, the tiles and tags over it, and the texting-consent banner.
 *
 * They were three requests, and each one asked the database who is calling
 * (user_roles and access_turned_off(), then the business's permission
 * overrides) before it read anything. Here the caller is resolved once and the
 * three parts share the answer (shareCallerLookups: reads only, one request).
 *
 * Each part is the same function its own server function runs, with the same
 * gate, and fails alone: a part that fails comes back as its message, not as
 * a failure of the others, so the page shows the same error and empty states
 * it showed when it asked for each part itself. A part left out of the ask is
 * absent from the answer.
 */
export const getClientsFirstLoad = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => firstLoadSchema.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    shareCallerLookups(context.supabase);
    const part = async <T>(
      run: (() => Promise<T>) | null,
    ): Promise<FirstLoadPart<T> | undefined> => {
      if (!run) return undefined;
      try {
        return { ok: true, data: await run() };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    };
    const [page, summary, coverage] = await Promise.all([
      part(data.page ? () => loadClientsPage(data.page!, context) : null),
      part(data.summary ? () => loadClientsSummary(context) : null),
      part(data.coverage ? () => loadSmsConsentCoverage(context) : null),
    ]);
    return { page, summary, coverage };
  });

/** Add or remove one tag across many clients: the Clients list's bulk bar.
 *  Tags could only be edited one client at a time, which Jobber's own users
 *  name as a chore, and now that imports bring tags in there are hundreds. */
export const bulkTagClients = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        ids: z.array(z.string().uuid()).min(1).max(500),
        tag: z.string().trim().min(1).max(40),
        action: z.enum(["add", "remove"]),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    // The same gate as editing tags on one client.
    const { orgId } = await requirePermission(supabase, userId, "view_client_directory");
    // Up to 500 ids, read 40 at a time: all of them in one GET was a query
    // string of about 19 KB (#617).
    const { idChunks } = await import("@/lib/supabase-paging.server");
    const reads = await Promise.all(
      idChunks(data.ids).map((ids) =>
        supabase.from("clients").select("id, tags").eq("organization_id", orgId).in("id", ids),
      ),
    );
    const rows: Array<{ id: string; tags: string[] | null }> = [];
    for (const r of reads) {
      if (r.error) throw writeRefused(r.error, "bulkTagClients");
      rows.push(...((r.data ?? []) as Array<{ id: string; tags: string[] | null }>));
    }
    const want = data.tag;
    const lc = want.toLowerCase();
    let changed = 0;
    const work = rows.flatMap((r) => {
      const tags = r.tags ?? [];
      const has = tags.some((t) => t.toLowerCase() === lc);
      if (data.action === "add" && has) return [];
      if (data.action === "remove" && !has) return [];
      const next =
        data.action === "add"
          ? [...tags, want].slice(0, 30)
          : tags.filter((t) => t.toLowerCase() !== lc);
      return [{ id: r.id, tags: next }];
    });
    for (let i = 0; i < work.length; i += 25) {
      const results = await Promise.all(
        work
          .slice(i, i + 25)
          .map((w) =>
            supabase
              .from("clients")
              .update({ tags: w.tags, updated_at: new Date().toISOString() })
              .eq("id", w.id)
              .eq("organization_id", orgId),
          ),
      );
      for (const r of results) {
        if (r.error) throw writeRefused(r.error, "bulkTagClients");
        changed += 1;
      }
    }
    return { changed, unchanged: (rows ?? []).length - changed };
  });
