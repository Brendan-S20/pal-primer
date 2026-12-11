import { expect, type Locator, type Page } from "@playwright/test";
import { watchForFreeze } from "./frozen-renderer";
import {
  CAMPAIGN_DRAFT_ID,
  CAMPAIGN_DRAFT_SUBJECT,
  CAMPAIGN_SENT_ID,
  CAMPAIGN_SENT_SUBJECT,
  CLIENT_ID,
  FIRST_CLEANUP_LONG_TIER_LABEL,
  LEAD_ID,
  LEAD_NAME,
  LONG_STAFF_NAME,
  LONG_VENDOR,
  ORG_ID,
  REFUND_CLIENT_NAME,
  REFUND_INVOICE_ID,
  ROUTING_UNKNOWN_REASON,
  QUOTE_ACCEPTED_ID,
  QUOTE_DRAFT_ID,
  QUOTE_PROSPECT_NAME,
} from "./dataset";

/**
 * The authenticated surfaces this sweep measures, and — the important half —
 * the proof that each one actually rendered.
 *
 * ── WHY EVERY SURFACE CARRIES ITS OWN PROOF ───────────────────────────────
 *
 * `every-public-page-at-every-width.spec.ts` explains why `settle()` exists:
 * every assertion in a sweep like this is of the form "nothing is wrong", and
 * on a blank page they are all true. It guards with element and character
 * counts, which is enough when the only way to get a blank page is a crash.
 *
 * Behind `/_authenticated` there is a second way, and it is not blank. An
 * expired session, a stub that stopped matching, a `beforeLoad` that decided
 * this account has no organization — every one of those lands on `/auth` or
 * `/no-workspace`, which are REAL PAGES. They render several hundred elements
 * and a thousand characters of text; they pass a size threshold with room to
 * spare; and they are laid out well, because the public half of this sweep has
 * been measuring them since the day it was written.
 *
 * So a signed-in sweep that only checks "something rendered" is a sweep that
 * can report 80 green assertions about the sign-in page. The count guard is
 * exactly the wrong shape for that failure — it is the same failure the public
 * sweep's comment describes, wearing a login form.
 *
 * Hence: a per-surface locator naming something ONLY THAT PAGE draws, and
 * `expectsData`, a fixture value that can only be on screen if the fixture
 * reached the component. "Users & roles" proves the settings page; "Alejandro
 * Villanueva-Castro" proves its table has rows in it. A page that renders its
 * heading and an empty state passes the first and fails the second, which is
 * the honest outcome — an empty table has no layout to measure.
 */
export type Surface = {
  /** Reads as the test name. */
  id: string;
  path: string;
  /** localStorage keys the route reads at mount to choose a layout. */
  prefs?: Record<string, string>;
  /** Something only this page draws. */
  proof: (page: Page) => Locator;
  /** Human name for the proof, for the failure message. */
  proofLabel: string;
  /** A fixture value that proves data reached the component, not just chrome. */
  expectsData: string;
  /** Open the control that does not exist until somebody opens it. */
  open?: (page: Page) => Promise<void>;
  /** What the `open` step is expected to have put on the screen. */
  opened?: (page: Page) => Locator;
  openedLabel?: string;
};

const CLIENT_DETAIL = `/clients/${CLIENT_ID}`;
const TENANT_DETAIL = `/platform/tenants/${ORG_ID}`;

/**
 * The More sheet (MobileTabBar) open and finished sliding in: Radix's
 * `data-state="open"` on the dialog, then every finite animation on it and
 * inside it settled. #962: the time clock row lives in this sheet, and the
 * step after the More tap asked for it while the sheet was still on its way
 * up. Infinite animations (a skeleton's pulse) are left out because they
 * never finish; the sheet's own slide-in is finite.
 */
async function moreSheetSettled(p: Page) {
  const sheet = p.getByRole("dialog", { name: "More" });
  await expect(sheet).toHaveAttribute("data-state", "open");
  // #813: this evaluate has hung on CI with nothing captured. The probe asks
  // the page a question of its own while the evaluate is pending, so a frozen
  // renderer fails in seconds with its evidence instead of the test timeout.
  // The evaluate still has to finish: nothing here waits less for it.
  const freeze = await watchForFreeze(p);
  const settled = sheet.evaluate((el) =>
    Promise.all(
      el
        .getAnimations({ subtree: true })
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
  settled.catch(() => {});
  await freeze.expectAnswers("the More sheet", "after opening it, while its animations settle");
  await settled;
}

export const SURFACES: Surface[] = [
  {
    // The account page. Carries the two most consequential controls in the
    // product -- "Ways to sign in" and Delete your account -- and neither had
    // ever been measured at any width, because this surface was not on the
    // list. Both shipped in the last two days.
    id: "/profile",
    path: "/profile",
    proof: (p) => p.getByText("Ways to sign in", { exact: true }).first(),
    proofLabel: 'the "Ways to sign in" card',
    expectsData: "Delete your account",
  },
  {
    // Added 2026-09-29 with calendar feeds. The card draws two rows and, once
    // a link is made, a box holding a 95-character URL and four buttons that
    // have to wrap on a phone. "Create link" on the all-visits row is the
    // open step (the other row needs a confirm), and the URL box is what it
    // has to put on screen. The data proof is the "last read" line, which
    // only draws when the fixture's lastFetchedAt reached the card.
    id: "/profile · calendar link",
    path: "/profile",
    proof: (p) => p.getByText("Calendar feed", { exact: true }).first(),
    proofLabel: 'the "Calendar feed" card',
    expectsData: "Last read by a calendar",
    open: async (p) => {
      await p.getByRole("button", { name: "Create link", exact: true }).first().click();
    },
    opened: (p) => p.getByRole("link", { name: "Add to Google Calendar" }),
    openedLabel: "the new link's buttons",
  },
  {
    id: "/dashboard",
    path: "/dashboard",
    proof: (p) => p.getByText("Today's schedule", { exact: false }).first(),
    proofLabel: 'the "Today\'s routes" header block',
    expectsData: "Alejandro Villanueva-Castro",
  },
  {
    id: "/routes · day board",
    path: "/routes",
    prefs: { "routes.viewMode": "board", "routes.range": "today" },
    proof: (p) => p.getByRole("button", { name: "Auto-routing" }),
    proofLabel: "the dispatch toolbar",
    expectsData: "Anastasia Vandermolen-Whitaker",
  },
  {
    // The week view shipped today. CLAUDE.md: "a seven-column week … does not
    // become usable by getting smaller", which is a claim about 360px.
    id: "/routes · week view",
    path: "/routes",
    prefs: { "routes.viewMode": "board", "routes.range": "week" },
    proof: (p) => p.getByText("Lanes", { exact: true }).first(),
    proofLabel: "the week lane strip",
    expectsData: "Alejandro Villanueva-Castro",
  },
  {
    // A floating card. It is invisible to any sweep that measures first paint,
    // and it is 320px of controls over a board — precisely the shape that
    // fails on a 360px viewport.
    id: "/routes · auto-routing card open",
    path: "/routes",
    prefs: { "routes.viewMode": "board", "routes.range": "today" },
    proof: (p) => p.getByRole("button", { name: "Auto-routing" }),
    proofLabel: "the dispatch toolbar",
    expectsData: "Anastasia Vandermolen-Whitaker",
    open: async (p) => {
      await p.getByRole("button", { name: "Auto-routing" }).click();
    },
    opened: (p) => p.getByRole("dialog", { name: "Auto-routing" }),
    openedLabel: "the auto-routing card",
  },
  {
    // The arrival-window override (20261002090400): a third pill, and the
    // two-row choice it opens inside the 320px card.
    id: "/routes · auto-routing arrival windows open",
    path: "/routes",
    prefs: { "routes.viewMode": "board", "routes.range": "today" },
    proof: (p) => p.getByRole("button", { name: "Auto-routing" }),
    proofLabel: "the dispatch toolbar",
    expectsData: "Anastasia Vandermolen-Whitaker",
    open: async (p) => {
      await p.getByRole("button", { name: "Auto-routing" }).click();
      await p.getByRole("button", { name: "Keep windows" }).click();
    },
    opened: (p) => p.getByRole("radiogroup", { name: "Arrival windows this run" }),
    openedLabel: "the arrival-window choice",
  },
  {
    id: "/clients",
    path: "/clients",
    proof: (p) => p.getByRole("heading", { name: "Clients", exact: true }).first(),
    proofLabel: 'the "Clients" heading',
    expectsData: "Kimberly-Anne Rutherford-Sinclair",
  },
  {
    id: "/clients/:id",
    path: CLIENT_DETAIL,
    proof: (p) => p.getByRole("tab", { name: "Reviews & referrals" }),
    proofLabel: "the nine-tab detail strip",
    expectsData: "Anastasia Vandermolen-Whitaker",
  },
  {
    // Seven address autocomplete fields were wired today; this is the first
    // step of the form that owns one.
    id: "/clients/new",
    path: "/clients/new",
    proof: (p) => p.getByRole("heading", { name: "New client" }).first(),
    proofLabel: 'the "New client" heading',
    expectsData: "Account type",
  },
  {
    // The wizard started from a lead: the "Started from the lead" panel and
    // the existing-client warning inside it sit above the stepper, and both
    // carry a 46-character name. "Account type" alone would pass on the blank
    // wizard, so the proof is the panel only a lead draws.
    id: "/clients/new?fromLead",
    path: `/clients/new?fromLead=${LEAD_ID}`,
    proof: (p) => p.getByText("Started from the lead").first(),
    proofLabel: 'the "Started from the lead" panel',
    expectsData: LEAD_NAME,
  },
  {
    id: "/invoices",
    path: "/invoices",
    proof: (p) => p.getByText("COLLECTED THIS MONTH").first(),
    proofLabel: "the invoice money row",
    expectsData: "Jean-Baptiste Moreau-Lachapelle",
  },
  {
    // Added with #617: the client picker searches on the server instead of
    // filling a <select> with the whole roster, which was empty past ~1,000
    // clients. Measured open, with nothing typed, so its list of the first
    // clients by name (long names and long streets) has to fit a 320px phone.
    id: "/invoices · new invoice client picker",
    path: "/invoices",
    proof: (p) => p.getByText("COLLECTED THIS MONTH").first(),
    proofLabel: "the invoice money row",
    expectsData: "Jean-Baptiste Moreau-Lachapelle",
    open: async (p) => {
      await p.getByRole("button", { name: "New invoice" }).first().click();
    },
    // The results are a list of buttons, not a listbox of options (a row was
    // an option holding a button: axe nested-interactive, gaps-r2-11 part 2).
    opened: (p) =>
      p
        .getByRole("dialog", { name: "New invoice" })
        .getByRole("list", { name: "Matching clients" })
        .getByRole("button")
        .first(),
    openedLabel: "the New invoice dialog's client search results",
  },
  {
    // Added 2026-09-28 with Refund on the invoice. The proof is the Refund
    // button itself, which only draws for a Stripe payment with money left on
    // it — so a fixture that stopped reaching the payments list fails here
    // rather than measuring the page without its one new control.
    id: "/invoices/:id",
    path: `/invoices/${REFUND_INVOICE_ID}`,
    proof: (p) => p.getByRole("button", { name: "Refund", exact: true }).first(),
    proofLabel: "the Refund button on the card payment",
    expectsData: REFUND_CLIENT_NAME,
  },
  {
    // Added 2026-09-29 with sales tax. The same invoice, proved by its tax
    // line: the one row a business that never set a rate never draws, so no
    // untaxed fixture could have measured it. The label is 39 characters and
    // has to wrap beside its amount on a 360px phone.
    id: "/invoices/:id · sales tax line",
    path: `/invoices/${REFUND_INVOICE_ID}`,
    proof: (p) => p.getByText("County and Special District Service Tax (8.25%)").first(),
    proofLabel: "the invoice's sales tax line",
    expectsData: REFUND_CLIENT_NAME,
  },
  {
    // The dialog, walked to its confirm step: the sentence with the exact
    // dollars and a 39-character name in it, and the button that moves money.
    // A 360px phone is where this has to fit, because that is where the owner
    // is standing when a customer asks for their money back.
    id: "/invoices/:id · refund confirm",
    path: `/invoices/${REFUND_INVOICE_ID}`,
    proof: (p) => p.getByRole("button", { name: "Refund", exact: true }).first(),
    proofLabel: "the Refund button on the card payment",
    expectsData: REFUND_CLIENT_NAME,
    open: async (p) => {
      await p.getByRole("button", { name: "Refund", exact: true }).first().click();
      await p.getByRole("button", { name: "Review refund" }).click();
    },
    opened: (p) => p.getByRole("button", { name: "Refund $147.60" }),
    openedLabel: "the confirm step's Refund $147.60 button",
  },
  {
    id: "/settings/users",
    path: "/settings/users",
    proof: (p) => p.getByRole("heading", { name: "Users & roles" }).first(),
    proofLabel: 'the "Users & roles" heading',
    expectsData: "Marguerite Delacroix-Bennett",
  },
  {
    // Settings -> Roles & permissions (#863): three cards of nineteen switch
    // rows each, a header with a title, a description and a Reset button
    // that has to wrap on a phone, and the "Changed" badge beside a label.
    // The data proof is the fixture's "last changed by" line, which only
    // draws when a role carries a change.
    id: "/settings/roles",
    path: "/settings/roles",
    proof: (p) => p.getByRole("heading", { name: "Roles & permissions" }).first(),
    proofLabel: 'the "Roles & permissions" heading',
    expectsData: "Last changed by Dana Whitfield-Ramirez",
  },
  {
    // The long-value case CLAUDE.md names by hand: a signup URL with nowhere
    // to break, in a box that may or may not let you read the end of it.
    // Since 2026-10-08 this is also the lead form's settings (the two public
    // forms became one), so the embed code and the customizer are on it too.
    id: "/settings/online-signup",
    path: "/settings/online-signup",
    proof: (p) => p.getByRole("heading", { name: "Signup & quote form" }).first(),
    proofLabel: 'the "Signup & quote form" heading',
    expectsData: "whitfield-ramirez-yard-and-waste-services",
  },
  {
    id: "/settings/scheduling",
    path: "/settings/scheduling",
    proof: (p) => p.getByRole("heading", { name: "Scheduling" }).first(),
    proofLabel: 'the "Scheduling" heading',
    expectsData: "The working day",
  },
  {
    // The two arrival-window rows and the read-only line that replaced the
    // "Average speed" field (20261002090400, 20261002090500).
    id: "/settings/scheduling · route optimizing",
    path: "/settings/scheduling",
    proof: (p) => p.getByText("Shortest driving (ignore arrival windows)").first(),
    proofLabel: "the arrival-window choice",
    expectsData: "Drive times come from real road data",
  },
  {
    // The owner's side of the calendar card: the access-code switch with the
    // paragraph explaining why it is off, under the same two link rows. The
    // switch only draws for manage_settings, and its label is the proof.
    id: "/settings/scheduling · calendar feeds",
    path: "/settings/scheduling",
    proof: (p) =>
      p.getByText("Say in technicians' own calendars when a visit has access details").first(),
    proofLabel: "the access-code switch",
    expectsData: "Last read by a calendar",
  },
  {
    id: "/my-day",
    path: "/my-day",
    proof: (p) => p.getByText("SAFETY WARNINGS", { exact: false }).first(),
    proofLabel: "a visit card's hazard banner",
    expectsData: "Anastasia Vandermolen-Whitaker",
  },
  {
    id: "/zones",
    path: "/settings/zones",
    proof: (p) => p.getByRole("heading", { name: "Zones" }).first(),
    proofLabel: 'the "Zones" heading',
    expectsData: "Ravenswood Manor / Lincoln Square North",
  },
  {
    // Added 2026-09-29 with first-cleanup pricing. The summary is measured by
    // "/zones" above; this opens the editor, where each answer is a row of a
    // label input, a price input and a remove button that has to WRAP at
    // 320px rather than squeeze the label to nothing. The long answer is the
    // proof the fixture reached the card: expectsData is checked before the
    // editor opens, while it is still text in the summary.
    id: "/zones · first-cleanup pricing",
    path: "/settings/zones",
    proof: (p) => p.getByRole("heading", { name: "First cleanup" }),
    proofLabel: 'the "First cleanup" card',
    expectsData: FIRST_CLEANUP_LONG_TIER_LABEL,
    open: async (p) => {
      await p.getByRole("button", { name: "Edit first-cleanup pricing" }).click();
    },
    opened: (p) => p.getByRole("button", { name: "Save first-cleanup pricing" }),
    openedLabel: 'the editor\'s "Save first-cleanup pricing" button',
  },
  {
    id: "/notifications",
    path: "/notifications",
    proof: (p) => p.getByRole("heading", { name: "Alerts" }).first(),
    proofLabel: 'the "Alerts" heading',
    expectsData: "Northbrook Homeowners Association #4471",
  },

  // ── The platform console. A separate shell with its own sidebar, and the
  //    audit's own note says it is desktop-only by intent — which is a claim
  //    about a phone that nobody has ever measured on one.
  {
    id: "/platform/overview",
    path: "/platform/overview",
    proof: (p) => p.getByText("Health of the SaaS at a glance").first(),
    proofLabel: "the overview strapline",
    // Was "CONVERSION PIPELINE", a section heading the page draws with or
    // without data. The routing-health card is the widest thing on this page
    // -- five-digit counts, and a failure reason that is one 66-character
    // word -- and this string is only on screen if getRoutingHealth reached
    // the card AND the card showed an unlabelled reason rather than drop it.
    expectsData: ROUTING_UNKNOWN_REASON,
  },
  {
    id: "/platform/tenants",
    path: "/platform/tenants",
    proof: (p) => p.getByText("Every organization on the platform").first(),
    proofLabel: "the tenants strapline",
    expectsData: "Scoopy Doo Waste Removal & Sanitation Cooperative",
  },
  {
    id: "/platform/tenants/:id",
    path: TENANT_DETAIL,
    proof: (p) => p.getByRole("tab", { name: "Audit" }),
    proofLabel: "the tenant tab strip",
    expectsData: "sub_1QxT7HkPmZ3vLd8RaFn2Wq0Bs",
  },
  {
    // The audit-diff view shipped today. It renders before/after values, so
    // it is a page full of opaque ids in narrow columns.
    id: "/platform/tenants/:id · audit diff",
    path: TENANT_DETAIL,
    proof: (p) => p.getByRole("tab", { name: "Audit" }),
    proofLabel: "the tenant tab strip",
    expectsData: "sub_1QxT7HkPmZ3vLd8RaFn2Wq0Bs",
    open: async (p) => {
      await p.getByRole("tab", { name: "Audit" }).click();
    },
    opened: (p) => p.getByText("changed to", { exact: false }).first(),
    openedLabel: "a before/after diff row",
  },
  {
    // Added 2026-08-20. This page was never swept, and it is the one screen
    // where a customer decides to spend money: the plan cards and the paragraph
    // above the card field are the only place the metered AI charge is
    // disclosed before payment. `expectsData` is the allowance line rather than
    // a price, because a card that renders the price and drops the allowance is
    // exactly the regression worth catching.
    id: "/settings/billing",
    path: "/settings/billing",
    proof: (p) => p.getByRole("heading", { name: "Manage subscription" }).first(),
    proofLabel: 'the "Manage subscription" heading',
    // Was "750 AI actions". The card stopped selling the AI allowance on
    // 2026-10-03; the employee allowance is the fixture fact it still draws.
    // Was "Includes N employees" until the Oct 9 pricing (#388) reworded the
    // card to "For teams of … · N active employees included". The fixture
    // follows the Oct 9 catalog, so its Growth plan includes 5 (#491).
    expectsData: "5 active employees included",
  },
  {
    // The pager shipped today, and it only exists past row 150.
    id: "/platform/users",
    path: "/platform/users",
    proof: (p) => p.getByText("Global directory across every tenant").first(),
    proofLabel: "the directory strapline",
    // "accounts" since #765: accounts with no business are listed too.
    expectsData: "of 173 accounts",
  },
  {
    // The user log (#1129): sign-ins and role changes come from the database
    // step, so the stub answers with those missing and the notice is measured.
    id: "/platform/users-log",
    path: "/platform/users-log",
    proof: (p) => p.getByText("Sign-ins and role changes appear once the database step is done.").first(),
    proofLabel: "the database-step notice",
    expectsData: "Invoice payment succeeded",
  },
  {
    id: "/platform/plans",
    path: "/platform/plans",
    proof: (p) => p.getByRole("heading", { name: "Plans" }).first(),
    proofLabel: 'the "Plans" heading',
    expectsData: "Enterprise (annual, invoiced)",
  },
  {
    // Eight columns of mostly numbers, two of them money that has to stay
    // readable side by side, and a 37-character client name in the first one.
    // Below md it is cards instead, which is the "dense grids reflow, they do
    // not shrink" rule rather than a nicety -- so this surface measures two
    // different layouts and both need to hold.
    id: "/pricing-drift",
    path: "/pricing-drift",
    proof: (p) => p.getByRole("heading", { name: "Who is off the rate card" }).first(),
    proofLabel: 'the "Who is off the rate card" heading',
    expectsData: "Kimberly-Anne Rutherford-Sinclair",
  },
  {
    // Added 2026-09-28. Until then this page was measured only by the
    // unlisted-route sweep, at two phone widths, with no fixture: it drew its
    // empty state and no "Preview form" button, and its header fit. On a real
    // org it laid out at 495px on a 360px phone. The proof is that button
    // rather than the heading, because the button only exists when the
    // lead-form config reached the page, and without it the header this
    // measures is narrower than the one that ships.
    id: "/leads",
    path: "/leads",
    proof: (p) => p.getByText("Preview form", { exact: true }).first(),
    proofLabel: 'the "Preview form" button, which only draws once the lead-form config arrived',
    expectsData: "genevieve.okonkwo-castellanos@lakeviewterracecondoassociation.example.com",
  },
  {
    // Added 2026-09-28, for the same reason. With no fixture the page threw on
    // a null and the unlisted sweep measured the error boundary; on a real org
    // it laid out at 786px on a 360px phone, and at 768 a half-width card's
    // table pushed it to 1025px. `expectsData` is a zone name because it can
    // only come from the per-zone table, the last of the grids to render.
    id: "/reports",
    path: "/reports",
    proof: (p) => p.getByText("Tech productivity", { exact: true }).first(),
    proofLabel: 'the "Tech productivity" card',
    expectsData: "Uptown / Edgewater Beach Commercial Grounds",
  },
  {
    // Added 2026-09-28 with the page. A week grid is the shape CLAUDE.md names
    // ("a seven-column week ... does not become usable by getting smaller"),
    // so below lg it is one card per person instead, and this surface
    // measures both. `expectsData` is the 46-character name, which only
    // arrives with the week's rows; the proof is a stat that only draws once
    // the sheet has been built from them.
    id: "/timesheets",
    path: "/timesheets",
    proof: (p) => p.getByText("Hours this week", { exact: true }).first(),
    proofLabel: 'the "Hours this week" stat',
    expectsData: LONG_STAFF_NAME,
  },
  {
    // The dialog a forgotten clock-out is fixed from. Opened on the longest
    // name's Saturday, the shift that runs past midnight, so the dialog draws
    // the split-shift wording beside a 46-character title.
    id: "/timesheets · a day opened",
    path: "/timesheets",
    proof: (p) => p.getByText("Hours this week", { exact: true }).first(),
    proofLabel: 'the "Hours this week" stat',
    expectsData: LONG_STAFF_NAME,
    open: async (p) => {
      await p
        .getByRole("button", { name: new RegExp(`^${LONG_STAFF_NAME}, Sat`) })
        .filter({ visible: true })
        .first()
        .click();
    },
    opened: (p) => p.getByText("part of a shift across midnight", { exact: false }).first(),
    openedLabel: "the day dialog's split-shift row",
  },
  {
    // "Add time" for a day nobody clocked: a person picker of long names and
    // four date and time fields in a dialog that has to fit a 360px phone.
    id: "/timesheets · add time",
    path: "/timesheets",
    proof: (p) => p.getByText("Hours this week", { exact: true }).first(),
    proofLabel: 'the "Hours this week" stat',
    expectsData: LONG_STAFF_NAME,
    open: async (p) => {
      await p.getByRole("button", { name: "Add time", exact: true }).click();
    },
    opened: (p) => p.getByRole("dialog", { name: "Add time" }),
    openedLabel: "the Add time dialog",
  },
  {
    // Added 2026-09-29 with expenses. A card per expense below lg puts a
    // 72-character vendor beside a seven-figure amount, and the month's total
    // above it is wider still; from lg it is a table whose vendor cell has to
    // truncate. `expectsData` is the vendor, which only arrives with the rows;
    // the proof is the category breakdown, which only draws once they are
    // summed.
    id: "/expenses",
    path: "/expenses",
    proof: (p) => p.getByText("By category", { exact: true }).first(),
    proofLabel: 'the "By category" card',
    expectsData: LONG_VENDOR,
  },
  {
    // The office's add form: a category, an amount and a date side by side
    // from sm, a person picker of long names, and a receipt row.
    id: "/expenses · add expense",
    path: "/expenses",
    proof: (p) => p.getByText("By category", { exact: true }).first(),
    proofLabel: 'the "By category" card',
    expectsData: LONG_VENDOR,
    open: async (p) => {
      await p.getByRole("button", { name: "Add expense", exact: true }).first().click();
    },
    opened: (p) => p.getByRole("dialog", { name: "Add expense" }),
    openedLabel: "the Add expense dialog",
  },
  {
    // The field half: My Day, a card's More options, "Log an expense". A
    // bottom sheet of seven category buttons, an amount, a date, a receipt
    // and a note, which has to hold at 320px with every target at 44.
    id: "/my-day · log an expense",
    path: "/my-day",
    proof: (p) => p.getByText("SAFETY WARNINGS", { exact: false }).first(),
    proofLabel: "a visit card's hazard banner",
    expectsData: "Anastasia Vandermolen-Whitaker",
    open: async (p) => {
      const card = p.locator("ol > li").first();
      await card.getByRole("button", { name: "More options" }).click();
      await card.getByRole("button", { name: "Log an expense" }).click();
    },
    opened: (p) => p.getByRole("dialog", { name: "Log an expense" }),
    openedLabel: "the Log an expense sheet",
  },
  {
    // The time clock, off My Day since 2026-10-08. Its way in is a "Time
    // clock" row: in the More sheet wherever the tab bar is, and at the foot
    // of the sidebar wherever the sidebar is the menu. Both open the one
    // clock sheet the layout mounts, which has to hold at 320px with Clock
    // out at 44.
    id: "/my-day · the time clock",
    path: "/my-day",
    proof: (p) => p.getByText("SAFETY WARNINGS", { exact: false }).first(),
    proofLabel: "a visit card's hazard banner",
    expectsData: "Anastasia Vandermolen-Whitaker",
    open: async (p) => {
      const more = p.locator('[data-tour="more"]');
      if (await more.isVisible()) {
        await more.click();
        await moreSheetSettled(p);
      }
      await p.locator("[data-time-clock-row]").filter({ visible: true }).first().click();
    },
    opened: (p) => p.getByRole("dialog", { name: "Time clock" }),
    openedLabel: "the time clock sheet",
  },
  {
    // Added 2026-09-28 with customer re-clean requests. Until then the unlisted
    // sweep measured this page's empty state only. A re-clean card puts a
    // sentence and a "Schedule re-clean" button on one row, and that button
    // only draws when a request with its original visit reached the page — so
    // it is the proof, and a 33-character client name is the data.
    id: "/concerns",
    path: "/concerns",
    proof: (p) => p.getByRole("button", { name: "Schedule re-clean" }).first(),
    proofLabel: 'the "Schedule re-clean" button, which only draws on a re-clean request',
    expectsData: "Kimberly-Anne Rutherford-Sinclair",
  },
  {
    // Added 2026-09-29 with extra cleanups from the portal. The row puts the
    // asked-for day and a long street beside Decline and Book it; "Book it"
    // only draws on an open extra-cleanup request, and opening it draws the
    // dialog with the date, the price the office must set (no one-off price
    // in the fixture) and the technician picker.
    id: "/concerns · extra cleanup",
    path: "/concerns",
    proof: (p) => p.getByRole("button", { name: "Book it", exact: true }).first(),
    proofLabel: 'the "Book it" button, which only draws on an extra-cleanup request',
    expectsData: "block party",
    open: async (p) => {
      await p.getByRole("button", { name: "Book it", exact: true }).first().click();
    },
    opened: (p) => p.getByRole("dialog", { name: "Book the extra visit" }),
    openedLabel: "the Book the extra visit dialog",
  },
  {
    // Added 2026-09-29. The page was only reached by the unlisted sweep and a
    // one-off spec that checks the cards exist. The extra-cleanup card draws
    // only for manage_settings and only once its settings arrived, and its
    // "Needs a price first" line only when the fixture has no price.
    id: "/settings/client-portal",
    path: "/settings/client-portal",
    proof: (p) => p.getByText("Extra visits from the portal", { exact: true }).first(),
    proofLabel: 'the "Extra visits from the portal" card',
    expectsData: "Needs a price first.",
  },
  {
    // Added 2026-09-28 with quotes. A row puts a label, a status badge and a
    // "not a client yet" note on one line, a 58-character prospect name under
    // it, and both totals beside it. The chips only draw once the list has
    // counted something, and the prospect's name only comes from the fixture.
    id: "/quotes",
    path: "/quotes",
    proof: (p) => p.getByRole("group", { name: "Filter by status" }),
    proofLabel: "the status filter chips",
    expectsData: QUOTE_PROSPECT_NAME,
  },
  {
    // An accepted quote to a prospect: the action row (Convert to client,
    // Copy link, Duplicate), the timeline with the signature, and the
    // document with a 60-character line and both totals. Convert only draws
    // on an accepted, unconverted quote, so it is the proof.
    id: "/quotes/:id · accepted",
    path: `/quotes/${QUOTE_ACCEPTED_ID}`,
    proof: (p) => p.getByRole("button", { name: "Convert to client" }),
    proofLabel: 'the "Convert to client" button',
    expectsData: "Genevieve Okonkwo-Castellanos de la Fuente",
  },
  {
    // A draft opens in the editor: a recipient switch, four line cards each
    // with a quantity, a price, a per-visit box and a remove button, which is
    // the row that has to wrap rather than widen at 320px.
    id: "/quotes/:id · draft",
    path: `/quotes/${QUOTE_DRAFT_ID}`,
    proof: (p) => p.getByRole("button", { name: "Save and send" }),
    proofLabel: 'the editor\'s "Save and send" button',
    expectsData: LEAD_NAME,
  },
  {
    // The same draft with "Add first cleanup" open: a picker holding the
    // owner's longest answer beside a dog count, and the add button that
    // carries the price. Added 2026-09-29 with first-cleanup pricing.
    id: "/quotes/:id · draft · first cleanup",
    path: `/quotes/${QUOTE_DRAFT_ID}`,
    proof: (p) => p.getByRole("button", { name: "Save and send" }),
    proofLabel: 'the editor\'s "Save and send" button',
    expectsData: LEAD_NAME,
    open: async (p) => {
      await p.getByRole("button", { name: "Add first cleanup" }).first().click();
      await p.locator("#quote-fc-choice").selectOption("three_months_or_never");
    },
    opened: (p) => p.getByRole("button", { name: "Add first cleanup, $150.00" }),
    openedLabel: 'the helper\'s "Add first cleanup, $150.00" button',
  },
  {
    // Added 2026-09-29 with campaigns. A row puts a status badge and an
    // audience label on one line, a 150-character subject under it, and a
    // line of four-digit counts beside it; one row of each status.
    id: "/campaigns",
    path: "/campaigns",
    proof: (p) => p.getByRole("link", { name: "New campaign" }),
    proofLabel: 'the "New campaign" link',
    expectsData: CAMPAIGN_SENT_SUBJECT,
  },
  {
    // A draft opens in the editor: two columns from lg, one below, with the
    // no-address warning on top, a 40-character tag chosen among thirty in
    // the audience picker, and a four-digit recipient count with every reason
    // somebody was left out. The subject is the page heading, which is how
    // the fixture proves it arrived. Then the preview is opened, because an
    // iframe is exactly the fixed-size thing that overflows a phone.
    id: "/campaigns/:id · draft",
    path: `/campaigns/${CAMPAIGN_DRAFT_ID}`,
    proof: (p) => p.getByRole("radiogroup", { name: "Who gets it" }),
    proofLabel: 'the "Who gets it" audience picker',
    expectsData: CAMPAIGN_DRAFT_SUBJECT,
    open: async (p) => {
      await p.getByRole("button", { name: "Show preview" }).click();
    },
    opened: (p) => p.locator('iframe[title="Email preview"]'),
    openedLabel: "the email preview",
  },
  {
    // A campaign that has gone: six stat tiles that reflow two, three and six
    // across, the reasons some were not sent, and the email itself.
    id: "/campaigns/:id · sent",
    path: `/campaigns/${CAMPAIGN_SENT_ID}`,
    proof: (p) => p.getByRole("heading", { name: "Why some were not sent" }),
    proofLabel: 'the "Why some were not sent" section',
    expectsData: CAMPAIGN_SENT_SUBJECT,
  },
];
