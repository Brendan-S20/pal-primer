// Auth, gateway, HTML and network text is raw text too: readRefused and
// writeRefused log it by code and hand the screen LOAD or SAVE.

import { inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";

import { READ_NOT_LOADED, WRITE_NOT_SAVED, readRefused, writeRefused } from "@/lib/error-tag";
import { isTransportFailure } from "@/lib/offline/run-or-queue";

afterEach(() => vi.restoreAllMocks());

const FAMILIES: Record<string, string[]> = {
  auth: ["JWT expired", "JWT issued at future", "invalid JWT: unable to parse", "Invalid API key"],
  gateway: ["Bad Gateway", "Service Unavailable", "Gateway Timeout"],
  html: [
    "<html>\r\n<head><title>502 secret-host</title></head></html>",
    "  <!DOCTYPE html><title>secret-host</title>",
    "upstream said: <html lang=en>secret-host",
    "<center>secret-host</center>",
  ],
  network: [
    "read ECONNRESET",
    "connect ETIMEDOUT 10.0.0.1:443",
    "getaddrinfo ENOTFOUND secret-host",
    "TypeError: fetch failed",
  ],
};

describe.each(Object.entries(FAMILIES))("%s text", (_family, messages) => {
  it.each(messages)("never reaches a screen: %s", (message) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const error = { message, code: "PGRST301" };
    expect(readRefused(error, "aRead").message).toBe(READ_NOT_LOADED);
    expect(writeRefused(error, "aWrite").message).toContain(WRITE_NOT_SAVED);
    expect(log).toHaveBeenCalledWith("aRead: read refused", "PGRST301");
    expect(inspect(log.mock.calls)).not.toContain(message);
  });
});

describe("the offline queue", () => {
  it("still retries a gateway timeout", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(isTransportFailure(writeRefused({ message: "Gateway Timeout" }, "aWrite"))).toBe(true);
  });
});

describe("our own words are kept", () => {
  it.each([
    "A completion photo is required before you can finish this visit.",
    "service_not_offered",
    "Not authorized",
    "Weather service unavailable",
  ])("%s", (message) => {
    expect(readRefused({ message }, "aRead").message).toBe(message);
    expect(writeRefused({ message }, "aWrite").message).toBe(message);
  });
});
