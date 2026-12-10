// A groomer's notes and add-on ticks, on the offline queue (#1313).
//
// Both were a plain request: with no signal the note was lost (and, once the
// groomer left the card, the typed text with it), and a tick rolled back with
// a network error. They now go through runOrQueue like the care log, start,
// complete and photos, and the card reads back what is still waiting on this
// device, so a queued note is still in the boxes and a queued tick stays
// ticked.
//
// A newer save for the same pet, or a newer tick for the same add-on,
// replaces the one still waiting. Both server calls set a value rather than
// add one, so only the last answer matters, and the queue stays one row per
// thing the groomer can see.

import { deleteAction, enqueueAction, listPending, type PendingAction } from "./queue";
import { resolveOfflineUserId } from "./action-owner";

export type GroomNoteFields = { blade: string; style: string; problems: string };

type GroomNoteAction = Extract<PendingAction, { kind: "groom_note" }>;
type GroomAddonAction = Extract<PendingAction, { kind: "groom_addon" }>;

const isNoteFor = (visitId: string, dogId: string) => (a: PendingAction) =>
  a.kind === "groom_note" && a.visitId === visitId && a.dogId === dogId;

const isAddonFor = (visitId: string, addonServiceId: string) => (a: PendingAction) =>
  a.kind === "groom_addon" && a.visitId === visitId && a.addonServiceId === addonServiceId;

async function dropWaiting(userId: string, match: (a: PendingAction) => boolean) {
  for (const a of (await listPending(userId)).filter(match)) await deleteAction(a.id);
}

export async function queueGroomNote(
  userId: string,
  visitId: string,
  dogId: string,
  note: GroomNoteFields,
): Promise<void> {
  await dropWaiting(userId, isNoteFor(visitId, dogId));
  await enqueueAction({ kind: "groom_note", userId, visitId, dogId, ...note });
}

export async function queueGroomAddon(
  userId: string,
  visitId: string,
  addonServiceId: string,
  done: boolean,
): Promise<void> {
  await dropWaiting(userId, isAddonFor(visitId, addonServiceId));
  await enqueueAction({ kind: "groom_addon", userId, visitId, addonServiceId, done });
}

/** The notes for one pet still waiting on this device, newest, or null. */
export async function queuedGroomNote(
  userId: string,
  visitId: string,
  dogId: string,
): Promise<GroomNoteFields | null> {
  const mine = (await listPending(userId)).filter(isNoteFor(visitId, dogId)) as GroomNoteAction[];
  const last = mine[mine.length - 1];
  return last ? { blade: last.blade, style: last.style, problems: last.problems } : null;
}

/** add-on id → the tick still waiting on this device, for one groom. */
export async function queuedGroomAddons(
  userId: string,
  visitId: string,
): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  for (const a of await listPending(userId)) {
    if (a.kind === "groom_addon" && a.visitId === visitId) {
      out.set((a as GroomAddonAction).addonServiceId, (a as GroomAddonAction).done);
    }
  }
  return out;
}

/** After a live save: drop the copy still waiting, so it cannot replay over
 *  the newer one. Never allowed to fail the save it follows. */
export async function forgetQueuedGroomNote(visitId: string, dogId: string): Promise<void> {
  try {
    await dropWaiting(await resolveOfflineUserId(), isNoteFor(visitId, dogId));
  } catch {
    /* nothing waiting, or no queue on this device */
  }
}

export async function forgetQueuedGroomAddon(
  visitId: string,
  addonServiceId: string,
): Promise<void> {
  try {
    await dropWaiting(await resolveOfflineUserId(), isAddonFor(visitId, addonServiceId));
  } catch {
    /* nothing waiting, or no queue on this device */
  }
}
