// Pure helpers for the Platform Admin Tenants list (#1129). No I/O: the server
// function feeds them rows it already read, and the unit tests feed them plain
// objects.

export type TenantMember = { user_id: string; role: string };
export type TenantAccount = {
  email: string | null;
  name?: string | null;
  last_sign_in_at: string | null;
};

/** The newest sign-in among an org's members, or null when none ever signed in
 *  (or none of the accounts could be read). Compares instants, not strings. */
export function latestSignIn(
  members: TenantMember[],
  accounts: Map<string, TenantAccount>,
): string | null {
  let best: string | null = null;
  let bestMs = -Infinity;
  for (const m of members) {
    const at = accounts.get(m.user_id)?.last_sign_in_at;
    if (!at) continue;
    const ms = Date.parse(at);
    if (Number.isNaN(ms)) continue;
    if (ms > bestMs) {
      bestMs = ms;
      best = at;
    }
  }
  return best;
}

/** The owner-role member to contact. Several owners: the one who signed in most
 *  recently, then the lowest user id so the pick never flips between loads. */
export function pickOwner(
  members: TenantMember[],
  accounts: Map<string, TenantAccount>,
): { name: string | null; email: string | null } | null {
  const owners = members.filter((m) => m.role === "owner");
  if (owners.length === 0) return null;
  const ms = (id: string) => {
    const t = Date.parse(accounts.get(id)?.last_sign_in_at ?? "");
    return Number.isNaN(t) ? -Infinity : t;
  };
  const sorted = [...owners].sort(
    (a, b) => ms(b.user_id) - ms(a.user_id) || a.user_id.localeCompare(b.user_id),
  );
  const acct = accounts.get(sorted[0].user_id);
  return { name: acct?.name?.trim() || null, email: acct?.email ?? null };
}

export type TenantChip = "all" | "trialing" | "past_due" | "suspended" | "comped";

export const TENANT_CHIPS: { key: TenantChip; label: string }[] = [
  { key: "all", label: "All" },
  { key: "trialing", label: "Trialing" },
  { key: "past_due", label: "Past due" },
  { key: "suspended", label: "Suspended" },
  { key: "comped", label: "Comped" },
];

export type TenantChipFields = {
  billing_status: string;
  plan_status?: string | null;
  suspended_at?: string | null;
  is_comped?: boolean | null;
};

export function matchesChip(r: TenantChipFields, chip: TenantChip): boolean {
  switch (chip) {
    case "all":
      return true;
    case "trialing":
      return r.plan_status === "trialing";
    case "past_due":
      return r.billing_status === "past_due" || r.plan_status === "past_due";
    case "suspended":
      return r.billing_status === "suspended" || !!r.suspended_at;
    case "comped":
      return r.is_comped === true;
  }
}

export function chipCounts(rows: TenantChipFields[]): Record<TenantChip, number> {
  const out = { all: 0, trialing: 0, past_due: 0, suspended: 0, comped: 0 };
  for (const r of rows) for (const c of TENANT_CHIPS) if (matchesChip(r, c.key)) out[c.key] += 1;
  return out;
}

/** "ended" once the trial date has passed, a short date while it is running,
 *  "-" when there is no trial date. */
export function trialEndsLabel(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return "-";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "-";
  if (t < now) return "ended";
  return new Date(t).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
