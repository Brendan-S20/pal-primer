// #1122: settings that save on a button said nothing once saved, and only
// Invoicing said anything before. Scheduling saves as you go and says so in a
// toast; a page with a Save button says where it stands beside that button,
// so moving between the two never leaves you guessing whether a change took.
import { useEffect, useState } from "react";
import { Check } from "lucide-react";

/** What the line beside a Save button reads. Pending edits win over an earlier
 *  save, so a field changed after saving reads unsaved again. */
export function saveStatusText(dirty: boolean, saved: boolean): string | null {
  if (dirty) return "Unsaved changes";
  if (saved) return "Saved";
  return null;
}

/** `saved` is true from a successful save until the next edit. Call `markSaved`
 *  once the saved values are back on the page (after the refetch), or the
 *  line would read "Unsaved changes" for the moment between the two. */
export function useSaveStatus(dirty: boolean) {
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (dirty) setSaved(false);
  }, [dirty]);
  return { saved, markSaved: () => setSaved(true) };
}

export function SaveStatus({ dirty, saved }: { dirty: boolean; saved: boolean }) {
  const text = saveStatusText(dirty, saved);
  // The live region stays mounted so a screen reader hears each change.
  return (
    <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
      {text === "Saved" && <Check className="mr-1 inline h-4 w-4 shrink-0 align-[-3px]" aria-hidden />}
      {text}
    </p>
  );
}
