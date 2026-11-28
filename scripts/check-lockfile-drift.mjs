// A Lovable build installs from bun.lock; the tests install from
// package-lock.json. This fails when the two resolve a different version of any
// direct dependency, so a publish cannot run code the tests never saw.
// package-lock.json is the source of truth.
//
//   node scripts/check-lockfile-drift.mjs
//
// To repair a drift, move the bun.lock entry to the package-lock.json version.
// To rebuild the whole file: delete bun.lock, run `bun install --lockfile-only`
// (bun migrates package-lock.json), then check "configVersion" is still 1.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** bun.lock is JSON with trailing commas. Strings are matched first and kept. */
export function parseBunLock(text) {
  return JSON.parse(text.replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, (_, str) => str ?? ""));
}

/** Direct dependencies the two lockfiles do not resolve to the same version. */
export function findDrift(manifest, packageLock, bunLock) {
  const direct = {
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.optionalDependencies,
  };
  return Object.keys(direct)
    .sort()
    .flatMap((name) => {
      const npm = packageLock.packages?.[`node_modules/${name}`]?.version;
      // A bun entry starts with "name@version"; the name may itself start with @.
      const id = bunLock.packages?.[name]?.[0];
      const bun = id?.slice(id.lastIndexOf("@") + 1);
      return npm && npm === bun ? [] : [{ name, npm, bun }];
    });
}

export function readLockfiles(root) {
  const read = (file) => readFileSync(resolve(root, file), "utf8");
  return [
    JSON.parse(read("package.json")),
    JSON.parse(read("package-lock.json")),
    parseBunLock(read("bun.lock")),
  ];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(fileURLToPath(import.meta.url), "../..");
  const drift = findDrift(...readLockfiles(root));
  if (drift.length) {
    console.error(`${drift.length} direct dependencies differ between package-lock.json and bun.lock:`);
    for (const { name, npm, bun } of drift) {
      console.error(`  ${name}: package-lock.json ${npm ?? "missing"}, bun.lock ${bun ?? "missing"}`);
    }
    process.exit(1);
  }
  console.log("package-lock.json and bun.lock resolve every direct dependency to the same version.");
}
