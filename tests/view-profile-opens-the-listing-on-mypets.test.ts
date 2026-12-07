// Brendan, 2026-12-07: "I just went to view Detroit Doo's listing from their
// settings and it put me here instead of the actual website:
// https://app.houndstack.com/pros". Settings > Directory's "View profile" was
// the app's relative /pros/{slug}, and an empty slug made it /pros/, which
// the app redirects to its search page. The listing's home is the
// directory's own site, and every link to it is built in one place.
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  directoryCanonicalUrl,
  directoryListingUrl,
  directoryOrigin,
  directorySitePath,
} from "@/lib/directory-site";
import { directoryHead } from "@/lib/directory";
import { appOrigin } from "@/lib/app-origin";
import { hostedSiteUrls } from "@/lib/texting-hosted-site";

const read = (f: string) => readFileSync(join(__dirname, "..", f), "utf8");

afterEach(() => {
  delete process.env.DIRECTORY_ORIGIN;
});

describe("a listing's public address", () => {
  it("is https://mypets.services/{slug}", () => {
    expect(directoryListingUrl("detroit-doo-disposal")).toBe(
      "https://mypets.services/detroit-doo-disposal",
    );
  });

  it("is no address at all for a missing or malformed slug, never the search page", () => {
    for (const bad of [null, undefined, "", "  ", "Detroit Doo", "../x", "a/b", "x?y", "é"]) {
      expect(directoryListingUrl(bad), String(bad)).toBeNull();
    }
  });

  it("is the same address texting files as the business's website", () => {
    expect(hostedSiteUrls("acme-scoop").website_url).toBe(directoryListingUrl("acme-scoop"));
  });
});

describe("Settings > Directory", () => {
  const src = read("src/routes/_authenticated/settings.directory.tsx");

  it("opens the saved listing on the directory's site, not the app's /pros", () => {
    expect(src).toMatch(/const profileUrl = directoryListingUrl\(data\.profile\?\.slug\)/);
    expect(src).not.toMatch(/`\/pros\//);
  });

  it("shows View profile only for a published listing with a valid address", () => {
    expect(src).toMatch(/data\.profile\?\.published && profileUrl \?/);
  });
});

describe("the app's /pros pages name the listing on the directory's site", () => {
  it("maps each /pros path to the directory's own path", () => {
    expect(directorySitePath("/pros")).toBe("/");
    expect(directorySitePath("/pros/compare")).toBe("/compare");
    expect(directorySitePath("/pros/acme-scoop")).toBe("/acme-scoop");
    expect(directorySitePath("/pros/acme-scoop/quote")).toBe("/acme-scoop/quote");
  });

  it("puts canonical and og:url at https://mypets.services/{slug}, not a redirecting /pros path", () => {
    const head = directoryHead({
      title: "t",
      description: "d",
      path: "/pros/detroit-doo-disposal",
      origin: directoryOrigin(),
    });
    expect(head.links).toEqual([
      { rel: "canonical", href: "https://mypets.services/detroit-doo-disposal" },
    ]);
    expect(head.meta).toContainEqual({
      property: "og:url",
      content: "https://mypets.services/detroit-doo-disposal",
    });
    expect(head.meta).toContainEqual({ name: "robots", content: "noindex, follow" });
  });

  it("keeps the app's own path when DIRECTORY_ORIGIN is set to the app", () => {
    process.env.DIRECTORY_ORIGIN = appOrigin();
    expect(directoryCanonicalUrl("/pros/acme-scoop")).toBe(`${appOrigin()}/pros/acme-scoop`);
  });
});
