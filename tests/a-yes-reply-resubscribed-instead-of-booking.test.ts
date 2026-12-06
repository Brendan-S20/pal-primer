// A customer who texted "Yes" to "Book Tuesday?" was told they were
// resubscribed, and nothing was booked: the hook read YES as a carrier keyword
// before the receptionist saw it (#1213). These drive the hook itself against a
// fake database; the booking tests call the model's tools and skip it.

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;
let db: Record<string, Row[]> = {};
const updates: Row[] = [];
let failReads: string | null = null;

function builder(table: string) {
  const tests: Array<(r: Row) => boolean> = [];
  let newestFirst = false;
  let max = Infinity;
  const rows = () => {
    let out = (db[table] ?? []).filter((r) => tests.every((t) => t(r)));
    if (newestFirst) out = [...out].sort((a, b) => b.created_at.localeCompare(a.created_at));
    return out.slice(0, max);
  };
  const add = (t: (r: Row) => boolean) => (tests.push(t), b);
  const b: any = {
    select: () => b,
    eq: (k: string, v: unknown) => add((r) => r[k] === v),
    neq: (k: string, v: unknown) => add((r) => r[k] !== v),
    gte: (k: string, v: string) => add((r) => r[k] >= v),
    is: (k: string) => add((r) => r[k] == null),
    not: (k: string) => add((r) => r[k] != null),
    or: (expr: string) => {
      const any = expr.split(",").map((part) => part.split(".eq."));
      return add((r) => any.some(([k, v]) => r[k] === v));
    },
    order: () => ((newestFirst = true), b),
    limit: (n: number) => ((max = n), b),
    insert: (payload: Row) => {
      (db[table] ??= []).push({ created_at: new Date().toISOString(), ...payload });
      const done: any = Promise.resolve({ data: null, error: null });
      done.select = () => ({ single: async () => ({ data: { id: "new" } }) });
      return done;
    },
    update: (payload: Row) => (updates.push(payload), b),
    maybeSingle: async () => ({ data: rows()[0] ?? null }),
    then: (res: (v: unknown) => unknown) =>
      Promise.resolve(
        failReads === table
          ? { data: null, error: { message: "down" } }
          : { data: rows(), count: rows().length, error: null },
      ).then(res),
  };
  return b;
}

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: (t: string) => builder(t) },
}));
let launched = true;
vi.mock("@/lib/receptionist-launch", () => ({
  get RECEPTIONIST_LAUNCHED() {
    return launched;
  },
}));
vi.mock("@/lib/twilio-inbound-auth.server", () => ({
  verifyTwilioInbound: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/twilio-credentials.server", () => ({ platformAccountHolderFrom: () => null }));
vi.mock("@/lib/sms-usage.server", () => ({
  recordSmsSegments: vi.fn(async () => {}),
  twimlReplySid: (s: string) => s,
}));
const notified: Row[] = [];
vi.mock("@/lib/notify-center.server", () => ({
  notifyRoles: vi.fn(async (_r: unknown, n: Row) => void notified.push(n)),
}));
const runAi = vi.fn(async (_input: Row) => ({
  reply: "Booked for Tuesday.",
  toolCalls: [],
  escalated: false,
  latencyMs: 1,
  model: "m",
  error: null,
}));
vi.mock("@/lib/ai-receptionist.server", () => ({ runAiReceptionist: runAi }));

const { Route } = await import("@/routes/api/public/hooks/twilio");
const post = (Route.options as any).server.handlers.POST;

const NUMBER = "+18885550100";
const PHONE = "+15125550100";
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const sentText = (extra: Row = {}): Row => ({
  organization_id: "org-a",
  client_id: "client-a",
  direction: "outbound",
  status: "sent",
  to_number: PHONE,
  body: "Book Tuesday?",
  ai_handled: false,
  staff_id: null,
  visit_id: null,
  created_at: ago(1),
  ...extra,
});
const aiAsked = (extra: Row = {}) => sentText({ ai_handled: true, ...extra });
// Staff texts keep the number as the office typed it.
const staffTexted = (extra: Row = {}) =>
  sentText({ staff_id: "staff-1", to_number: "(512) 555-0100", ...extra });

async function text(body: string) {
  const form = new URLSearchParams({ From: PHONE, To: NUMBER, Body: body, MessageSid: "SM1" });
  const res = await post({
    request: new Request("https://app.example.com/api/public/hooks/twilio", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
    }),
  });
  return (await res.text()) as string;
}

let optedOut = false;
const seed = (messages: Row[], logs: Row[] = []) => {
  db = {
    organizations: [
      {
        id: "org-a",
        name: "Acme Scoop",
        sms_from_number: NUMBER,
        ai_receptionist_enabled: true,
      },
    ],
    clients: [
      {
        id: "client-a",
        organization_id: "org-a",
        primary_phone: "(512) 555-0100",
        sms_opt_out: optedOut,
      },
    ],
    messages,
    ai_receptionist_logs: logs,
  };
};

beforeEach(() => {
  launched = true;
  optedOut = false;
  failReads = null;
  updates.length = 0;
  notified.length = 0;
  runAi.mockClear();
});

describe("Yes answers the question that was asked", () => {
  it("goes to the receptionist after its own question", async () => {
    seed([aiAsked()]);
    const out = await text("Yes");
    expect(runAi).toHaveBeenCalledWith(expect.objectContaining({ userText: "Yes" }));
    expect(out).toContain("Booked for Tuesday.");
    expect(out).not.toContain("resubscribed");
    expect(updates).toEqual([]);
  });

  it("goes to the office after a person's question", async () => {
    seed([staffTexted()]);
    expect(await text("YES")).toBe("<Response/>");
    expect(runAi).not.toHaveBeenCalled();
    expect(notified).toHaveLength(1);
  });
});

describe("Yes still resubscribes", () => {
  it("someone who is opted out", async () => {
    optedOut = true;
    seed([aiAsked()]);
    expect(await text("Yes")).toContain("resubscribed");
    expect(updates).toEqual([{ sms_opt_out: false }]);
  });

  it("after the unsubscribe confirmation", async () => {
    seed([aiAsked({ created_at: ago(2) }), sentText({ body: "You are unsubscribed" })]);
    expect(await text("Yes")).toContain("resubscribed");
  });

  it("when nothing was asked", async () => {
    seed([]);
    expect(await text("Yes")).toContain("resubscribed");
  });

  it("while the receptionist is not launched", async () => {
    launched = false;
    seed([aiAsked()]);
    expect(await text("Yes")).toContain("resubscribed");
  });

  it("whenever the word is START", async () => {
    seed([aiAsked()]);
    expect(await text("START")).toContain("resubscribed");
  });
});

describe("a client saved without +1 is still that client", () => {
  it("has their STOP recorded", async () => {
    seed([]);
    await text("STOP");
    expect(updates).toEqual([{ sms_opt_out: true }]);
  });

  it("reaches the receptionist as a client, not a stranger", async () => {
    seed([aiAsked()]);
    await text("Yes");
    expect(runAi).toHaveBeenCalledWith(expect.objectContaining({ clientId: "client-a" }));
  });
});

describe("the first reply says it is automated", () => {
  it("labels it even when the client has had other texts", async () => {
    seed([sentText({ body: "Reminder: Friday" })]);
    const out = await text("Can you come Tuesday?");
    expect(out).toContain("Acme Scoop automated assistant: Booked for Tuesday.");
  });

  it("does not repeat it", async () => {
    seed([aiAsked()]);
    expect(await text("Tuesday works")).not.toContain("automated assistant");
  });
});

describe("the receptionist is quiet while a person has the conversation", () => {
  const handoff = (hours: number) => ({
    id: "log-1",
    organization_id: "org-a",
    from_number: PHONE,
    escalated: true,
    created_at: ago(hours),
  });

  it("after a handoff", async () => {
    seed([aiAsked()], [handoff(2)]);
    expect(await text("Yes")).toBe("<Response/>");
    expect(runAi).not.toHaveBeenCalled();
    expect(notified).toHaveLength(1);
  });

  it("after a staff reply", async () => {
    seed([staffTexted({ created_at: ago(3) }), aiAsked()]);
    await text("What time?");
    expect(runAi).not.toHaveBeenCalled();
    expect(notified).toHaveLength(1);
  });

  it("answers again a day later", async () => {
    seed([staffTexted({ created_at: ago(30) })], [handoff(25)]);
    await text("What time?");
    expect(runAi).toHaveBeenCalledTimes(1);
  });

  it("is not paused by an on-my-way text, which is about a visit", async () => {
    seed([staffTexted({ visit_id: "visit-1" })]);
    await text("What time?");
    expect(runAi).toHaveBeenCalledTimes(1);
  });

  it("stays quiet when it cannot tell", async () => {
    failReads = "ai_receptionist_logs";
    seed([]);
    await text("What time?");
    expect(runAi).not.toHaveBeenCalled();
  });
});
