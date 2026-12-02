// /clients asks for three things when it opens: a page of clients, the tiles
// and tags over it, and the texting-consent banner. Each is its own query with
// its own cache entry, so each used to be its own request, and each request
// asked the database who is calling before it read anything (#900).
//
// readTogether keeps the three queries exactly as they are and changes only
// how they are sent: reads of different parts that start in the same tick
// travel in one getClientsFirstLoad request, and every query gets its own
// part back. A part that failed rejects its own query with the same message
// it would have had; a part the answer lacks, or a read made alone (a page
// turn, a filter, a refetch), goes through the function it always used.

import type { FirstLoadAsk, getClientsFirstLoad } from "@/lib/clients.functions";

type Ask = FirstLoadAsk;
type Answer = Awaited<ReturnType<typeof getClientsFirstLoad>>;
export type FirstLoadSlot = "page" | "summary" | "coverage";
type Send = (args: { data: Ask }) => Promise<Answer>;

type Waiter = {
  resolve: (v: any) => void;
  reject: (e: unknown) => void;
  direct: () => Promise<unknown>;
};
type Batch = { send: Send; ask: Ask; waiters: Partial<Record<FirstLoadSlot, Waiter>> };

let pending: Batch | null = null;

/**
 * One part of the first load. `input` is what the part's own function takes
 * (the page's filters; nothing for the other two), `direct` reads that part
 * the way it was read before, and `send` is the bundled request.
 */
export function readTogether<T>(
  slot: FirstLoadSlot,
  input: unknown,
  send: Send,
  direct: () => Promise<T>,
): Promise<T> {
  // A second read of the same part in the same tick is not folded in.
  if (pending?.waiters[slot]) return direct();
  if (!pending) {
    pending = { send, ask: {}, waiters: {} };
    setTimeout(flush, 0);
  }
  const batch = pending;
  if (slot === "page") batch.ask.page = input as Ask["page"];
  else batch.ask[slot] = true;
  return new Promise<T>((resolve, reject) => {
    batch.waiters[slot] = { resolve, reject, direct };
  });
}

async function flush() {
  const batch = pending;
  pending = null;
  if (!batch) return;
  const entries = Object.entries(batch.waiters) as [FirstLoadSlot, Waiter][];
  // Alone, a read has nothing to share: ask for it the way it always was.
  if (entries.length < 2) {
    for (const [, w] of entries) w.direct().then(w.resolve, w.reject);
    return;
  }
  let answer: Answer;
  try {
    answer = await batch.send({ data: batch.ask });
  } catch (e) {
    for (const [, w] of entries) w.reject(e);
    return;
  }
  for (const [slot, w] of entries) {
    const part = answer?.[slot];
    if (!part) w.direct().then(w.resolve, w.reject);
    else if (part.ok) w.resolve(part.data);
    else w.reject(new Error(part.error));
  }
}
