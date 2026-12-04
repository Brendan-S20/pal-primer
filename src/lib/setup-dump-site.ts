// Step 5 ("Where the day ends"): the one-tap "Use my business address" for
// the dump site's address field (#1174, item 3). It only fills the field from
// the business address the page already loaded (org-branding contact_address);
// the owner can still edit it and must still press Save. No address on file
// means no shortcut.

/** The business address to offer as the dump-site address, or null when none
 *  is on file (blank or whitespace counts as none). */
export function businessAddressForDumpSite(
  contactAddress: string | null | undefined,
): string | null {
  const a = (contactAddress ?? "").trim();
  return a ? a : null;
}
