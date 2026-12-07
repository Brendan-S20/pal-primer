// #1189: shared forms (every business sees them) gave pet waste examples.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(p, "utf8");

const spots: [string, string, string][] = [
  ["src/routes/get-started.tsx", 'placeholder="Riverside Pet Care"', "Acme Pet Waste Removal"],
  ["src/routes/no-workspace.tsx", 'placeholder="Riverside Pet Care"', "Acme Pet Waste Removal"],
  [
    "src/components/settings/ClientPortalCards.tsx",
    'placeholder="Riverside Pet Care"',
    "Acme Pet Waste Removal",
  ],
  [
    "src/routes/_authenticated/invoices.index.tsx",
    'placeholder="Description (e.g. Extra dog)"',
    "Extra yard",
  ],
  [
    "src/components/ProvisionLocation.tsx",
    'placeholder="Riverside Pet Care North Austin"',
    "Scoop Troop",
  ],
  [
    "src/routes/_authenticated/review.tsx",
    "e.g. Confirmed with the tech, the visit was done, the tablet clock was wrong.",
    "the yard was serviced",
  ],
];

describe("shared forms show neutral placeholder examples (#1189)", () => {
  it.each(spots)("%s", (file, wanted, old) => {
    const src = read(file);
    expect(src).toContain(wanted);
    expect(src).not.toContain(old);
  });
});
