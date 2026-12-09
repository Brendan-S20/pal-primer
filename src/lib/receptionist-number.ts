import type { ManagedTextingState } from "@/lib/managed-texting";

// The AI receptionist answers texts on the business's own Managed texting
// number. Without an approved number there is nothing for it to answer, so the
// add-on cannot be bought and the receptionist cannot be switched on (#1215).
// "Approved" is Managed texting's own `active` state; under review, needing
// details or not added are all "not yet".

export const RECEPTIONIST_NEEDS_NUMBER =
  "The AI Receptionist answers texts on your Managed texting number. Finish setting up Managed texting first, and it can be added or switched on once that number is approved.";

/** Null when the business has an approved number, otherwise the sentence to refuse with. */
export function receptionistNumberRefusal(
  state: ManagedTextingState | undefined | null,
): string | null {
  return state === "active" ? null : RECEPTIONIST_NEEDS_NUMBER;
}

// Calls are not on offer yet (#1213, PR D): the switch is not shown and the
// server refuses it, whatever the texts launch does.
export const RECEPTIONIST_VOICE_LAUNCHED = false;

export const RECEPTIONIST_CALLS_NOT_AVAILABLE =
  "Answering calls is not available yet. The AI Receptionist answers texts.";
