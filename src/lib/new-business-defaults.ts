// Whether a NEW business requires a completion photo, by what it runs (#915).
//
// Product spec, locked 2026-11-16 (issue #915):
//
//   1. Keep the default ON for pet-waste (scooper) businesses, existing ones
//      included, with no change for anyone live. For NEW businesses whose
//      only services are walking, sitting, grooming or training, default it
//      OFF. Owners can still change it in Settings.
//   3. No migration may change existing orgs' require_completion_photo. A
//      new-org default set by segment at setup is fine.
//
// So the column default (`NOT NULL DEFAULT true`, 20260928050000) stays what
// it is, and this decides only what a business still being set up is moved
// to once it says what it runs. A scoop after a dog has been in the yard is
// work the client cannot see, and the photo is the proof; a walk, a sit, a
// groom or a lesson is work the client saw or is told about another way.

import type { ServiceLine } from "@/lib/service-lines";

/** The lines whose businesses start with the photo rule off, when a business
 *  runs nothing else. `other` is not here: it is not offered, and an unknown
 *  segment keeps the column default. */
export const PHOTO_OPTIONAL_LINES: readonly ServiceLine[] = [
  "dog_walking",
  "pet_sitting",
  "mobile_grooming",
  "training",
];

/** The completion-photo default for a new business that runs `lines`. On for
 *  anything that includes pet waste, and for an answer that is empty or not
 *  understood (the column's default, which is what every business had);
 *  off only when every line is one of PHOTO_OPTIONAL_LINES. */
export function newBusinessRequiresCompletionPhoto(lines: readonly string[]): boolean {
  if (lines.length === 0) return true;
  return !lines.every((l) => (PHOTO_OPTIONAL_LINES as readonly string[]).includes(l));
}

/** What the setup step shows for "Require a completion photo to finish a
 *  visit" and what, if anything, it writes (#1151).
 *
 *  Shown: what the owner picked, else what is stored when the owner (or an
 *  earlier visit to Settings) already chose something other than the default
 *  for the saved lines, or the setup is done; else the default for the lines
 *  now ticked. This is the same "still the default?" test
 *  followNewBusinessPhotoDefault runs on the server.
 *
 *  `write` is the owner's pick, or null when it was never touched. A pick is
 *  always written, even when it equals what is stored: the lines are saved
 *  first and may move the setting to their default, and the owner's pick has
 *  to win over that. */
export function setupCompletionPhotoChoice(input: {
  /** organizations.require_completion_photo as read; null/undefined: unread. */
  stored: boolean | null | undefined;
  savedLines: readonly string[];
  lines: readonly string[];
  /** null until the owner touches the control. */
  typed: boolean | null;
  alreadyDone: boolean;
}): { value: boolean; write: boolean | null } {
  const forLines = newBusinessRequiresCompletionPhoto(input.lines);
  let value: boolean;
  if (input.typed !== null) value = input.typed;
  else if (typeof input.stored !== "boolean") value = forLines;
  else if (input.alreadyDone) value = input.stored;
  else if (input.stored !== newBusinessRequiresCompletionPhoto(input.savedLines))
    value = input.stored;
  else value = forLines;
  return { value, write: input.typed };
}
