// Platform > Sends & jobs (#1129 item 6): what failed and why, without
// showing a message body, a token or a whole phone number.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { JOB_SOURCES, addressOnly, maskPhone, safeReason, webhookReason } from "@/lib/platform-jobs";
import { readJobs } from "@/lib/platform-jobs-read.server";

const read = (p: string) => readFileSync(fileURLToPath(new URL(`../${p}`, import.meta.url)), "utf8");

function fake(rows: Record<string, any[]>) {
  const calls: Array<[string, string, ...unknown[]]> = [];
  return {
    calls,
    from(table: string) {
      const chain: any = {
        then: (ok: any, no: any) =>
          Promise.resolve({ data: rows[table] ?? [], error: null, count: 120 }).then(ok, no),
      };
      for (const m of ["select", "eq", "in", "or", "not", "order", "range", "insert", "update", "delete"]) {
        chain[m] = (...args: unknown[]) => (calls.push([table, m, ...args]), chain);
      }
      return chain;
    },
  };
}

describe("masking", () => {
  it("keeps only the last four digits of a phone number", () => {
    expect(maskPhone("+17345550142")).toBe("•••• 0142");
    expect(maskPhone("12")).toBe("••••");
    const why = safeReason("The 'To' number +1 (734) 555-0142 is not valid (code 21211) on 2026-12-08")!;
    expect(why).not.toMatch(/734|555/);
    expect(why).toContain("•••• 0142");
    expect(why).toContain("21211");
    expect(why).toContain("2026-12-08");
  });

  it("removes an email address a provider quoted back", () => {
    expect(safeReason("Mailbox pat.smith+dog@example.test does not exist")).toBe(
      "Mailbox [removed] does not exist",
    );
    expect(safeReason("550 <pat@mail.example.test>: rejected, cc o'neil@x.test")).toBe(
      "550 <[removed]>: rejected, cc [removed]",
    );
    expect(safeReason("https://user@host.test/a failed for a@b.test")).toBe(
      "https://host.test failed for [removed]",
    );
  });

  it("takes no longer on 200k characters with no @ than a linear scan does", () => {
    // "a%" repeated: every position starts a possible local part, so an
    // unbounded quantifier rescans the rest each time (about 4s at 50k).
    const long = "a%".repeat(100_000);
    const before = process.cpuUsage();
    safeReason(long);
    const used = process.cpuUsage(before);
    expect((used.user + used.system) / 1000).toBeLessThan(1000);
  });

  it("takes no longer on 100k characters of letters and dots than a linear scan does", () => {
    // "a." repeated has a word boundary at every letter and nothing that ends
    // a scheme, so an unbounded scheme pattern rescans the rest each time.
    const long = "a.".repeat(50_000);
    const before = process.cpuUsage();
    safeReason(long);
    const used = process.cpuUsage(before);
    expect((used.user + used.system) / 1000).toBeLessThan(1000);
    expect(safeReason("see https://host.test/a?token=zzz now")).toBe("see https://host.test now");
  });

  it("removes keys, tokens and the path of a web address", () => {
    const why = safeReason(
      "Bearer abc.def sk_live_51Habcdefgh eyJhbGciOi.eyJzdWIi.c2ln whsec_abcdefgh123 " +
        "GET https://user:pw@api.example.test/v1/hook/s3cret?token=zzz failed",
    )!;
    expect(why).not.toMatch(/abc\.def|51H|eyJ|abcdefgh123|s3cret|zzz|user:pw/);
    expect(why).toContain("https://api.example.test failed");
  });

  it("leaves a date alone beside a bracket or a number", () => {
    expect(safeReason("window (2026-12-08) closed")).toBe("window (2026-12-08) closed");
    expect(safeReason("HTTP 429 2026-12-08 rate limited")).toBe("HTTP 429 2026-12-08 rate limited");
  });

  it("masks a phone number that follows or precedes a date", () => {
    expect(safeReason("since 2026-12-08 3135551234 unreachable")).toBe(
      "since 2026-12-08 •••• 1234 unreachable",
    );
    expect(safeReason("3135551234 2026-12-08")).toBe("•••• 1234 2026-12-08");
  });

  it("strips credentials from an address of any scheme", () => {
    expect(safeReason("postgres://admin:hunter2@db.example.test:5432/app down")).toBe(
      "postgres://db.example.test:5432 down",
    );
    expect(safeReason("redis://:s3cretpw@cache:6379")).toBe("redis://cache:6379");
    expect(safeReason("https://user:p/ss@host.test/a")).toBe("https://host.test");
    expect(safeReason("amqp://u:p@ss@mq.test/v")).toBe("amqp://mq.test");
    expect(safeReason("https://host.test:8443/a@b")).toBe("https://host.test:8443");
  });

  it("removes Basic authorization and key=value secrets", () => {
    expect(safeReason("Authorization: Basic dXNlcjpwdw== refused")).toBe(
      "Authorization: Basic [removed] refused",
    );
    expect(safeReason("bad api_key=ab12cd34ef56&x=1")).toBe("bad api_key=[removed]&x=1");
    expect(safeReason("Basic subscription required")).toBe("Basic subscription required");
  });

  it("drops what a webhook receiver replied with, and a recipient's name", () => {
    expect(webhookReason('HTTP 500: {"body":"see you at 9"}')).toBe("HTTP 500");
    expect(addressOnly("Pat Doe <pat@example.test>")).toBe("pat@example.test");
  });
});

describe("the read", () => {
  it("pages 50 rows, newest first, and masks the number", async () => {
    const db = fake({
      messages: [{ id: "m1", created_at: "2026-12-08T10:00:00Z", organization_id: "o1", to_number: "+17345550142", status: "failed", error: null }],
      organizations: [{ id: "o1", name: "Test Kennel" }],
    });
    const out = await readJobs(db, { source: "text", failuresOnly: true, page: 1 });
    expect(db.calls).toContainEqual(["messages", "range", 50, 99]);
    expect(db.calls).toContainEqual(["messages", "order", "created_at", { ascending: false }]);
    expect(db.calls).toContainEqual(["messages", "eq", "direction", "outbound"]);
    expect(out).toMatchObject({ total: 120, page: 1 });
    expect(out.rows[0]).toMatchObject({ to: "•••• 0142", org: "Test Kennel" });
    expect(JSON.stringify(out)).not.toContain("7345550142");
  });

  it("never selects a body or payload, and never writes", async () => {
    for (const { id } of JOB_SOURCES) {
      for (const failuresOnly of [true, false]) {
        const db = fake({});
        await readJobs(db, { source: id, failuresOnly, page: 0 });
        for (const [, method, arg] of db.calls) {
          expect(["insert", "update", "delete"]).not.toContain(method);
          if (method !== "select") continue;
          expect(String(arg)).not.toMatch(/\*|body|payload|metadata|user_text|reply_text|tool_calls|result/);
        }
      }
    }
  });

  it("checks platform admin before any read", () => {
    const src = read("src/lib/platform-jobs.functions.ts");
    expect(src.indexOf('"is_platform_admin"')).toBeGreaterThan(-1);
    expect(src.indexOf('throw new Error("Forbidden")')).toBeLessThan(src.indexOf("client.server"));
  });
});
