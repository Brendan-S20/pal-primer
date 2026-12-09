/** Entry codes for the two server reads that use the service role: the client
 *  portal and the "gate code changed" alert (#1221). Once migration
 *  20261209160000 has run, the columns hold ciphertext and only
 *  property_codes_for_server opens them. Before it, the function does not
 *  exist and the columns hold the values themselves, so both work.
 *
 *  No access check here: the caller must already have established that it
 *  may see these properties. */

const CODE_FIELDS = [
  "gate_code",
  "lock_box_code",
  "key_location",
  "key_tag",
  "alarm_notes",
] as const;

/** PostgREST's "no such function", and Postgres's. */
const NOT_APPLIED = new Set(["PGRST202", "42883"]);

/** The rows with every code field they carry replaced by its plain value.
 *  Throws rather than hand back a value it could not open. */
export async function openPropertyCodes<R extends { id: string }>(
  admin: any,
  rows: R[],
): Promise<R[]> {
  if (rows.length === 0) return rows;
  const { data, error } = await admin.rpc("property_codes_for_server", {
    _property_ids: rows.map((r) => r.id),
  });
  if (error) {
    if (NOT_APPLIED.has(error.code)) return rows;
    // The message can quote a row, so only the code is logged.
    console.warn("[property-codes] could not open", error.code);
    throw new Error("The entry details couldn't be loaded. Please try again.");
  }
  const opened = new Map<string, Record<string, string | null>>(
    ((data ?? []) as Array<Record<string, string | null>>).map((d) => [d.property_id as string, d]),
  );
  return rows.map((row) => {
    const plain = opened.get(row.id);
    if (!plain) throw new Error("The entry details couldn't be loaded. Please try again.");
    const out: Record<string, unknown> = { ...row };
    for (const f of CODE_FIELDS) if (f in out) out[f] = plain[f] ?? null;
    return out as R;
  });
}
