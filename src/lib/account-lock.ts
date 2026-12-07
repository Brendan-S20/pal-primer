// The account lock (owner, 2026-10-09; spec NP-12).
//
//   Day 14 with no plan   the account is LOCKED until a plan is chosen, and its
//                         data is kept for 30 days. A locked account reaches
//                         the plan picker, checkout and its own data export,
//                         and nothing else: not the dashboard, clients, the
//                         field app, the client portal or settings.
//   A cancelled plan,     once it has ended, is locked the same way.
//   ended
//   Data export           either kind of lock can export for 30 days from when
//                         the trial or the plan ended (trial: Brendan,
//                         2026-12-07, #1220).
//   Choosing a plan       unlocks it at once.
//
// This replaces the 2026-08-20 decision that "the account pauses" meant only
// that GROWTH paused (src/lib/trial.ts keeps the history). `restricted`, which
// trialStateFor has computed since BUILD-7 and nothing read, is what this file
// reads: it already carries the two rules that must survive, the
// TRIAL_ENFORCEMENT switch and the TRIAL_ENFORCEMENT_FROM grandfather date.
//
// Enforced in three places, all reading this file:
//   * the `_authenticated` layout's beforeLoad, which sends a locked account to
//     Plan & billing (src/routes/_authenticated/route.tsx);
//   * a global server-function middleware, which refuses every server function
//     not on the list below (src/start.ts → src/lib/account-lock.server.ts);
//   * the customer portal, which answers as if the business had no portal.
import { trialStateFor, type TrialState } from "@/lib/trial";

/** Days a locked account's data is kept, and it may export it. */
export const LOCKED_DATA_DAYS = 30;

export const ACCOUNT_LOCKED_MESSAGE = "Your account is locked. Choose a plan to unlock it.";

/**
 * What a non-owner reads while the account is locked (Brendan, 2026-11-09, on
 * #748). They cannot choose a plan, so the notice says whose move it is, in
 * one line, rather than the owner's "Choose a plan to unlock it".
 */
export function nonOwnerLockedNotice(reason: AccountLockReason, purchaseAllowed = true): string {
  // A store build names no purchase verb (app-store-billing): the same fact,
  // without "subscribe".
  if (!purchaseAllowed) {
    return reason === "plan_ended"
      ? "This account's plan has ended. The owner manages the plan."
      : "This account's trial has ended. The owner manages the plan.";
  }
  return reason === "plan_ended"
    ? "This account's plan has ended. Ask the owner to subscribe."
    : "This account's trial has ended. Ask the owner to subscribe.";
}

/**
 * What a CUSTOMER reads when the business they are paying is locked. Worded
 * like the existing "can't take cards" refusal: it does not tell the
 * business's own client about the business's HoundStack bill.
 */
export const BUSINESS_PAYMENTS_PAUSED_MESSAGE =
  "This business can't take card payments online right now. Please contact them directly.";

/** What staff read when a charge is refused because the account is locked. */
export const PAYMENTS_LOCKED_MESSAGE =
  "This account can't take payments until the owner subscribes.";

export type AccountLockReason = "trial_ended" | "plan_ended";

export type AccountLock =
  | { locked: false }
  | {
      locked: true;
      reason: AccountLockReason;
      /** ISO timestamp the lock began, when known. */
      since: string | null;
      /** Last moment data export is allowed; null when no end date is on file. */
      exportUntil: string | null;
    };

export type LockInput = {
  plan_status: string | null;
  billing_status: string | null;
  trial_ends_at: string | null;
  stripe_subscription_id: string | null;
  created_at: string | null;
  is_comped?: boolean | null;
  current_period_end?: string | null;
  suspended_at?: string | null;
};

const DAY_MS = 86_400_000;

function exportDeadline(since: string | null): string | null {
  return since ? new Date(Date.parse(since) + LOCKED_DATA_DAYS * DAY_MS).toISOString() : null;
}

export function accountLockFor(
  org: LockInput | null | undefined,
  now: Date = new Date(),
): AccountLock {
  if (!org || org.is_comped) return { locked: false };
  const state: TrialState = trialStateFor(
    {
      planStatus: org.plan_status,
      billingStatus: org.billing_status,
      trialEndsAt: org.trial_ends_at,
      hasSubscription: !!org.stripe_subscription_id,
      createdAt: org.created_at,
    },
    now,
  );
  if (!state.restricted) return { locked: false };
  if (state.phase === "expired") {
    const since = org.trial_ends_at;
    return { locked: true, reason: "trial_ended", since, exportUntil: exportDeadline(since) };
  }
  if (state.phase === "lapsed") {
    const suspended =
      !!org.suspended_at ||
      (org.plan_status ?? "").toLowerCase() === "suspended" ||
      (org.billing_status ?? "").toLowerCase() === "suspended";
    // A suspension is the platform's decision, with its own banner and its own
    // way back; it is not a plan to choose, so it is not this lock.
    if (suspended) return { locked: false };
    const since = org.current_period_end ?? null;
    return { locked: true, reason: "plan_ended", since, exportUntil: exportDeadline(since) };
  }
  return { locked: false };
}

/** May a locked account export its data right now? For 30 days after its trial
 *  or plan ended (or, with no end date on file, at all). */
export function exportAllowed(lock: AccountLock, now: Date = new Date()): boolean {
  if (!lock.locked) return true;
  return !lock.exportUntil || now.getTime() <= Date.parse(lock.exportUntil);
}

/** The one page a locked account may open: Plan & billing, which holds the plan
 *  picker, checkout and the data export. */
export const PATHS_OPEN_WHEN_LOCKED = ["/settings/billing"] as const;

export function pathOpenWhenLocked(pathname: string): boolean {
  return PATHS_OPEN_WHEN_LOCKED.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/**
 * The server functions a locked account may still call, by the file that
 * defines them and, where a file also holds functions it may not call, by name.
 * Everything here is either the plan picker and checkout, the shell needed to
 * draw them, or leaving (deleting your own account).
 */
export const SERVER_FNS_OPEN_WHEN_LOCKED: Record<string, "*" | readonly string[]> = {
  // Plan picker, checkout, invoices, payment methods, cancel and resume.
  "src/lib/billing.functions.ts": "*",
  // Add-on cards on the same page; buying one still needs an active plan.
  "src/lib/platform-addons.functions.ts": ["listPlatformAddons", "cancelPlatformAddon"],
  "src/lib/founding-offer.functions.ts": "*",
  // The shell: who am I, which org, what is the trial state, is it locked.
  "src/lib/org.functions.ts": ["getMyOrg"],
  // The same org and lock in one request. Locked, it returns nothing else.
  "src/lib/shell-context.functions.ts": ["getShellContext"],
  // The account menu's own name and email, beside Sign out.
  "src/lib/profile.functions.ts": ["getMyProfile"],
  "src/lib/platform.functions.ts": ["getPlatformContext"],
  "src/lib/trial.functions.ts": "*",
  "src/lib/account-lock.functions.ts": "*",
  // Export decides for itself (30 days from when the trial or plan ended).
  "src/lib/account-export.functions.ts": "*",
  // A locked person can still leave.
  "src/lib/delete-account.functions.ts": "*",
};

export function serverFnOpenWhenLocked(
  meta: { name?: string; filename?: string } | null | undefined,
): boolean {
  if (!meta?.filename) return false;
  const file = meta.filename.replace(/\\/g, "/").replace(/^\.?\//, "");
  const key = Object.keys(SERVER_FNS_OPEN_WHEN_LOCKED).find(
    (k) => file === k || file.endsWith(`/${k}`),
  );
  if (!key) return false;
  const allowed = SERVER_FNS_OPEN_WHEN_LOCKED[key];
  return allowed === "*" || (!!meta.name && allowed.includes(meta.name));
}
