// What the AI usage screens and notices say about counting and price (#1215,
// readiness #1213, decision #1116).
//
// Counting: the code counts ONE ACTION FOR EVERY TEXT ANSWERED
// (ai-receptionist.server.ts), so a conversation of four replies is four
// actions. This page used to say a conversation counts once however many
// replies it takes, which would have billed customers for more than they were
// told.
//
// Price: on the web the terms mirror the texting terms (#1108): what is
// included, then what each extra costs. The iOS and Android apps sell nothing
// of HoundStack's (app-store-billing), so there they say how much was used and
// never a price, an overage total, a ceiling in actions or a way to buy more.
// The same rule covers text stored for everyone to read (the review queue), so
// that text never carries a price.

/** One sentence, on every platform. */
export const AI_ACTION_COUNTING_SENTENCE = "One action is one reply to a text.";

/** The web terms line, in the shape of the texting terms ("1,000 texts a
 *  month included, then $10 per extra 500"). `rateCents` is what the usage
 *  state reports for each action past the allowance. */
export function aiOverageTermsLine(included: number, rateCents: number): string {
  return `${included.toLocaleString("en-US")} AI actions a month included, then $${(rateCents / 100).toFixed(2)} each. ${AI_ACTION_COUNTING_SENTENCE}`;
}

/** The 80% notice written to the review queue. Readable on every platform, so
 *  it names no price and no way to pay. */
export function aiAllowanceWarningReason(used: number, included: number): string {
  // <= 500 chars: review_items_reason_check.
  return (
    `AI usage is at ${used.toLocaleString("en-US")} of the ${included.toLocaleString("en-US")} actions included this month. ` +
    `Nothing is paused. AI stops only at the monthly ceiling.`
  );
}
