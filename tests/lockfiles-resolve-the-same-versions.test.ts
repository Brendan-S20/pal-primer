import { describe, expect, it } from "vitest";
import { findDrift, parseBunLock, readLockfiles } from "../scripts/check-lockfile-drift.mjs";

describe("bun.lock and package-lock.json", () => {
  it("resolve every direct dependency to the same version", () => {
    expect(findDrift(...readLockfiles(process.cwd()))).toEqual([]);
  });

  it("names a version mismatch and a dependency missing from either file", () => {
    const manifest = {
      dependencies: { "@a/same": "^1.0.0", drifted: "^1.0.0" },
      devDependencies: { "no-bun": "1.0.0", "no-npm": "1.0.0" },
    };
    const packageLock = {
      packages: {
        "node_modules/@a/same": { version: "1.0.0" },
        "node_modules/drifted": { version: "1.0.1" },
        "node_modules/no-bun": { version: "1.0.0" },
      },
    };
    const bunLock = parseBunLock(`{
      "packages": {
        "@a/same": ["@a/same@1.0.0", "", {}, "sha512-a,}"],
        "drifted": ["drifted@1.0.0", "", {}, "sha512-b"],
        "no-npm": ["no-npm@1.0.0", "", {}, "sha512-c"],
      },
    }`);

    expect(findDrift(manifest, packageLock, bunLock)).toEqual([
      { name: "drifted", npm: "1.0.1", bun: "1.0.0" },
      { name: "no-bun", npm: "1.0.0", bun: undefined },
      { name: "no-npm", npm: undefined, bun: "1.0.0" },
    ]);
    expect(bunLock.packages["@a/same"][3]).toBe("sha512-a,}");
  });
});
