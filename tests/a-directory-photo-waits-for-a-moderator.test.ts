// A directory photo is public only after a moderator approves it (#630;
// mypets v2 step 5b: photos and moderation).
//
// This file:
//   * pins 20261112110000: numbered after every migration on main and every
//     open PR's, file only, additive (drops no column, table, function or
//     view; the view keeps every column it had, in place, and adds photos
//     last), the bucket created IN the file and private, its storage policies
//     owner-only (and platform admin to read) with no anon and no overwrite,
//     the table shut to anon with two-step sign-in, a client able to UPDATE
//     only alt and position, the guard holding pending / attestation / the
//     eight, and the queue and moderator platform-admin only;
//   * pins the CONTRACT: the view's columns, the keys of a photo, the
//     proof's expected keys, the e2e's list and PUBLIC_LISTING_FIELDS /
//     PUBLIC_PHOTO_FIELDS are one list, and toDirectoryListings keeps
//     approved-photo fields only whatever the view returns;
//   * pins the MODERATION STATES (pending / approved / rejected): what an
//     owner reads, what counts toward the eight, what the queue offers;
//   * pins the UPLOAD: the attestation word for word, refused without it,
//     alt required and at most 140, the owner's own folder only;
//   * pins NO CREDIT LINE anywhere: Settings, /platform, the server
//     functions, the view;
//   * runs tests/sql/a-directory-photo-waits-for-a-moderator.proof.sql
//     against a real database when one answers (skipped, loudly, when none
//     does). CI's database job runs the same proof through supabase/proofs/.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  DIRECTORY_PHOTOS_MAX,
  DIRECTORY_PHOTO_ALT_MAX,
  DIRECTORY_PHOTO_ATTESTATION,
  DIRECTORY_PHOTO_BUCKET,
  DIRECTORY_PHOTO_MAX_BYTES,
  DIRECTORY_PHOTO_STATUSES,
  DIRECTORY_PHOTO_STATUS_LABEL,
  DIRECTORY_PHOTO_TYPES,
  PUBLIC_LISTING_FIELDS,
  PUBLIC_PHOTO_FIELDS,
  countsTowardPhotoLimit,
  directoryPhotoPath,
  isDirectoryPhotoKey,
  isDirectoryPhotoPath,
  isDirectoryPhotoUrl,
  photoAltProblem,
  photoFileProblem,
  type DirectoryListing,
  type DirectoryPhoto,
} from "@/lib/directory";
import { toDirectoryListings } from "@/lib/directory.functions";
import {
  addDirectoryPhotoSchema,
  servePublicDirectoryPhoto,
} from "@/lib/directory-photos.functions";
import { STAYS_IN_BROWSER } from "@/lib/android-app-links";
import { stripImageMetadata } from "@/lib/image-metadata";
import { ORG_STORAGE_BUCKETS } from "@/lib/account-deletion.server";

// A proof waits its turn for the shared lock (the-proofs-take-turns.test.ts).
vi.setConfig({ testTimeout: 300_000 });

const ROOT = join(import.meta.dirname, "..");
const STAMP = "20261112110000";
const NAME = "a-directory-photo-is-public-only-after-a-moderator-approves-it";
const MIGRATION = join(ROOT, `supabase/migrations/${STAMP}_${NAME}.sql`);
const PROOF = join(ROOT, "tests/sql/a-directory-photo-waits-for-a-moderator.proof.sql");

// This proof replays the database only up to the photo migration, so the view it
// sees has the sixteen columns of its day. #969 (20261118010000) appends
// public_email / public_phone later; its own test pins the eighteen.
const PHOTO_ERA_FIELDS = PUBLIC_LISTING_FIELDS.filter(
  (f) => f !== "public_email" && f !== "public_phone",
);
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const codeOnly = (s: string) =>
  s
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n");
const sql = () => codeOnly(readFileSync(MIGRATION, "utf8"));

// Exact both ways, as the step 7 contract does.
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const _listing: Exact<(typeof PUBLIC_LISTING_FIELDS)[number], keyof DirectoryListing> = true;
const _photo: Exact<(typeof PUBLIC_PHOTO_FIELDS)[number], keyof DirectoryPhoto> = true;
void _listing;
void _photo;

/** Top-level SELECT items of a view, by alias or bare `p.column`. */
function viewColumns(view: string): string[] {
  const select = view
    .split(/\bAS\s+SELECT\b/)[1]
    .split(/\n\s+FROM public\.directory_profiles p\b/)[0];
  const items: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of select) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      items.push(cur);
      cur = "";
    } else cur += ch;
  }
  items.push(cur);
  return items.map((it) => {
    const t = it.trim();
    return /\bAS ([a-z_]+)$/.exec(t)?.[1] ?? /^[a-z]+\.([a-z_]+)$/.exec(t)?.[1] ?? `?${t}`;
  });
}

const viewOf = (s: string) =>
  s.split("CREATE OR REPLACE VIEW public.directory_public_listings")[1].split(";")[0];
const view = () => viewOf(sql());
const photosExpr = () => view().split("AS book_path,")[1].split("AS photos")[0];

// ── The migration ────────────────────────────────────────────────────────────
describe("the migration", () => {
  it("is timestamped after every other migration and every open PR's, with a proof beside it", () => {
    const files = readdirSync(join(ROOT, "supabase/migrations")).filter((f) => f.endsWith(".sql"));
    expect(files.filter((f) => f.startsWith(STAMP))).toEqual([`${STAMP}_${NAME}.sql`]);
    // Main's newest before it is 20261112100000 (step 7, #928); the open PRs
    // checked when this was written hold 20261112080000 (#912) and lower.
    expect(STAMP > "20261112100000").toBe(true);
    // #912 was later renamed to 20261116060000 so it sorts after main. It
    // redefines invoice_paid_cents only and does not touch the directory view.
    const LATER_AND_UNRELATED = [
      "20261116060000_succeeded-payments-count-only-what-was-kept.sql",
      "20261118020000_the-demo-geo-backup-table-is-closed-to-the-api.sql", // does not touch the directory view
      "20261118030000_an-invite-is-not-blocked-by-a-membership-that-is-over.sql", // does not touch the directory view
      "20261118040000_a-business-that-drops-pet-waste-no-longer-ends-days-at-a-dump.sql",
      "20261118050000_the-clients-page-reads-newest-first-from-an-index.sql",
      "20261119140000_the-forecast-cache-is-not-readable-by-other-businesses.sql", // does not touch the directory view
      "20261123160000_texting-counts-segments-1000-included-then-10-per-500.sql", // does not touch the directory view
      "20261123200000_a-signed-in-business-cannot-read-the-platforms-own-tables.sql", // does not touch the directory view
      "20261124120000_texting-usage-recount-takes-turns-and-the-bill-recounts.sql", // does not touch the directory view
      "20261128120000_a-renamed-starting-service-stays-the-default.sql", // does not touch the directory view
      "20261128120100_an-invite-may-carry-a-name.sql", // does not touch the directory view
      "20261130120000_an-invitation-is-accepted-through-its-link.sql", // does not touch the directory view
      "20261130130000_owner-invites-come-from-an-owner.sql", // does not touch the directory view
      "20261130140000_invites-are-read-signed-in-or-by-the-server.sql", // does not touch the directory view
      "20261130150000_owner-invites-are-read-by-an-owner.sql", // does not touch the directory view
      "20261202040000_the-platform-reads-who-signed-in-and-who-changed-roles.sql", // does not touch the directory view
      "20261203010000_the-clients-tiles-and-tags-come-from-one-read.sql", // only names the view_client_directory permission
      "20261206210000_turning-a-person-off-signs-them-out.sql", // does not touch the directory view
      "20261208210000_a-client-signs-the-business-terms.sql", // does not touch the directory view
      "20261207100000_a-business-uploads-its-logo.sql", // a storage bucket for logos only
      "20261207110000_a-website-box-answer-is-kept-with-the-request.sql", // does not touch the directory view
      "20261208230000_only-a-demo-account-is-reseeded.sql", // does not touch the directory view
      "20261209160000_entry-codes-are-encrypted-in-the-database.sql", // property entry codes only
      "20261209190000_a-new-business-is-finished-in-one-database-call.sql", // signup only; does not touch the directory view
    ];
    for (const f of LATER_AND_UNRELATED.filter((f) => files.includes(f))) {
      expect(read(`supabase/migrations/${f}`).replaceAll("view_client_directory", "")).not.toMatch(
        /directory/i,
      );
    }
    // 20261118010000 (#969, public_email / public_phone) replaces the view only
    // to append two columns: tests/a-directory-profile-can-publish-a-contact.test.ts pins it.
    const CONTACT_MIGRATION = "20261118010000";
    // 20261124130000 (#1002) adds one owner-only writer for the two contact
    // columns and leaves the public view alone.
    const CONTACT_WRITER = "20261124130000_a-directory-owner-publishes-a-contact.sql";
    expect(read(`supabase/migrations/${CONTACT_WRITER}`).replace(/^\s*--.*$/gm, "")).not.toMatch(
      /\bVIEW\b|directory_public_(listings|rows)/i,
    );
    expect(
      files
        .filter((f) => !LATER_AND_UNRELATED.includes(f) && f !== CONTACT_WRITER)
        .map((f) => f.slice(0, 14))
        .filter((v) => v !== CONTACT_MIGRATION)
        .sort()
        .at(-1),
    ).toBe(STAMP);
    expect(readFileSync(MIGRATION, "utf8")).toMatch(/PROPOSED MIGRATION\. File only/);
    expect(read(`supabase/proofs/${STAMP}-${NAME}.sql`)).toMatch(
      /\\ir \.\.\/\.\.\/tests\/sql\/a-directory-photo-waits-for-a-moderator\.proof\.sql/,
    );
  });

  it("is additive: it drops no column, table, function or view, and changes no column", () => {
    const s = sql();
    expect(s).not.toMatch(/DROP\s+(TABLE|COLUMN|FUNCTION|VIEW|SCHEMA|INDEX)\b/i);
    expect(s).not.toMatch(/ALTER TABLE[^;]*DROP/i);
    expect(s).not.toMatch(/ALTER COLUMN/i);
    // The only DROPs are IF EXISTS of this file's own policies and trigger,
    // so it replays twice.
    for (const m of s.matchAll(/DROP (POLICY|TRIGGER) IF EXISTS ([^;]+);/g)) {
      expect(m[2], m[0]).toMatch(
        /^("directory photos [a-z ]+"|directory_profile_photos_guard) ON /,
      );
    }
    // Nothing else of the directory's is redefined.
    expect(s).not.toMatch(
      /FUNCTION public\.(directory_search|directory_profiles_by_slug|directory_public_rows|directory_booking_handoff|set_directory_profile|set_directory_profile_areas|set_directory_booking)\b/,
    );
    // No operations state: it reads and writes no tenant row.
    expect(s).not.toMatch(/INSERT INTO public\./);
    expect(s).not.toMatch(/UPDATE public\.organizations/);
  });

  it("creates the bucket in this file, private, 5 MB, JPEG / PNG / WebP", () => {
    const s = sql();
    expect(s).toMatch(
      /INSERT INTO storage\.buckets \(id, name, public, file_size_limit, allowed_mime_types\)\s+VALUES \('directory-photos', 'directory-photos', false, 5242880,\s+ARRAY\['image\/jpeg', 'image\/png', 'image\/webp'\]\)\s+ON CONFLICT \(id\) DO UPDATE SET public = false,/,
    );
    expect(s).not.toMatch(/public = true/i);
    expect(DIRECTORY_PHOTO_BUCKET).toBe("directory-photos");
    expect(DIRECTORY_PHOTO_MAX_BYTES).toBe(5242880);
    expect(Object.keys(DIRECTORY_PHOTO_TYPES)).toEqual(["image/jpeg", "image/png", "image/webp"]);
  });

  it("gives the bucket owner-only read, upload and delete, a moderator read, and nothing to anon or to overwrite", () => {
    const s = sql();
    const policies = [
      ...s.matchAll(/CREATE POLICY "([^"]+)" ON storage\.objects FOR (\w+) TO (\w+)/g),
    ];
    expect(policies.map((m) => [m[1], m[2], m[3]])).toEqual([
      ["directory photos read", "SELECT", "authenticated"],
      ["directory photos upload", "INSERT", "authenticated"],
      ["directory photos delete", "DELETE", "authenticated"],
    ]);
    const check = s.split("FUNCTION public.can_use_directory_photo(")[1].split("$fn$;")[0];
    // Read: the owner, or a platform admin.
    expect(check).toMatch(
      /IF action = 'read' THEN\s+RETURN public\.has_role\(auth\.uid\(\), _org, 'owner'::public\.app_role\)\s+OR public\.is_platform_admin\(auth\.uid\(\)\);/,
    );
    // Upload and delete: the owner only.
    expect(check).toMatch(
      /IF NOT public\.has_role\(auth\.uid\(\), _org, 'owner'::public\.app_role\) THEN RETURN false; END IF;/,
    );
    expect(s).toMatch(
      /REVOKE ALL ON FUNCTION public\.can_use_directory_photo\(text, text\) FROM PUBLIC, anon;/,
    );
    expect(s).toMatch(/public\.can_use_directory_photo\(name, 'read'\)\);/);
    expect(s).toMatch(/public\.can_use_directory_photo\(name, 'upload'\)\);/);
    expect(s).toMatch(/public\.can_use_directory_photo\(name, 'delete'\)\);/);
  });

  // The review of 04649ef4 (#931): with delete and upload open on any name
  // in its folder, an owner could delete an approved photo's file and upload
  // other bytes under its name; the row stayed approved and the photo route
  // served them.
  it("freezes a file any photo row names: no delete, no upload under its name, before the cap or anything else", () => {
    const check = sql().split("FUNCTION public.can_use_directory_photo(")[1].split("$fn$;")[0];
    const freeze = check.indexOf(
      "IF EXISTS (SELECT 1 FROM public.directory_profile_photos ph WHERE ph.path = name) THEN\n    RETURN false;",
    );
    expect(freeze).toBeGreaterThan(-1);
    // After the owner check, before the upload branch and the final allow.
    expect(freeze).toBeGreaterThan(check.indexOf("IF NOT public.has_role("));
    expect(freeze).toBeLessThan(check.indexOf("IF action = 'upload' THEN"));
    expect(freeze).toBeLessThan(check.lastIndexOf("RETURN true;"));
    // No status filter: a pending or rejected photo's file is frozen too.
    expect(check.slice(freeze, freeze + 120)).not.toMatch(/status/);
    // The proof shows it, and a mutant without it.
    const proof = readFileSync(PROOF, "utf8");
    expect(proof).toMatch(/PROOF FAILED \[freeze\]: A''s owner deleted an approved photo''s file/);
    expect(proof).toMatch(/pg_temp\.refused\('freeze: upload under an approved photo''s name'/);
    expect(proof).toMatch(/mutation reproduces: without the freeze/);
    // And the app deletes the row before the file.
    const fns = read("src/lib/directory-photos.functions.ts");
    const remove = fns.split("export const removeMyDirectoryPhoto")[1].split("export const")[0];
    expect(remove.indexOf('.from("directory_profile_photos")')).toBeLessThan(
      remove.indexOf(".storage.from(DIRECTORY_PHOTO_BUCKET).remove("),
    );
  });

  it("caps files waiting for their row at three per business, and sweeps strays", () => {
    const check = sql().split("FUNCTION public.can_use_directory_photo(")[1].split("$fn$;")[0];
    expect(check).toMatch(
      /IF action = 'upload' THEN[\s\S]*o\.name LIKE _org::text \|\| '\/%'[\s\S]*NOT EXISTS \(SELECT 1 FROM public\.directory_profile_photos ph WHERE ph\.path = o\.name\)\) < 3;/,
    );
    expect(readFileSync(PROOF, "utf8")).toMatch(
      /pg_temp\.refused\('cap: a fourth file with no row'/,
    );
    const fns = read("src/lib/directory-photos.functions.ts");
    const get = fns.split("export const getMyDirectoryPhotos")[1].split("export const")[0];
    expect(get).toMatch(/await sweepStrayUploads\(/);
    expect(fns).toMatch(/export const STRAY_UPLOAD_MINUTES = 10;/);
  });

  it("makes the table: alt required and at most 140, new photos pending, shut to anon, two-step sign-in", () => {
    const s = sql();
    const table = s
      .split("CREATE TABLE IF NOT EXISTS public.directory_profile_photos (")[1]
      .split(");")[0];
    for (const col of [
      "id uuid PRIMARY KEY",
      "organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE",
      "path text NOT NULL",
      "alt text NOT NULL",
      "position integer NOT NULL",
      "rights_attested_at timestamptz NOT NULL",
      "status text NOT NULL DEFAULT 'pending'",
      "moderated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL",
      "moderated_at timestamptz",
    ]) {
      expect(table).toContain(col);
    }
    expect(table).toMatch(/char_length\(alt\) BETWEEN 1 AND 140/);
    expect(DIRECTORY_PHOTO_ALT_MAX).toBe(140);
    expect(table).toMatch(/status IN \('pending', 'approved', 'rejected'\)/);
    expect(table).toMatch(/split_part\(path, '\/', 1\) = organization_id::text/);
    // No credit, source, photographer or licence column.
    expect(table).not.toMatch(/credit|source|photographer|licen[cs]e|pexels/i);
    expect(s).toMatch(/ALTER TABLE public\.directory_profile_photos ENABLE ROW LEVEL SECURITY;/);
    expect(s).toMatch(/SELECT public\.require_mfa_policy\('public\.directory_profile_photos'\);/);
    expect(s).toMatch(
      /REVOKE ALL ON public\.directory_profile_photos FROM PUBLIC, anon, authenticated;/,
    );
    expect(s).toMatch(
      /GRANT UPDATE \(alt, position\) ON public\.directory_profile_photos TO authenticated;/,
    );
    expect(s).not.toMatch(/GRANT[^;]*directory_profile_photos[^;]*TO[^;]*anon/);
    // Four owner policies, nobody else's.
    const own = [
      ...s.matchAll(
        /CREATE POLICY "directory photos owner (\w+)" ON public\.directory_profile_photos\s+FOR (\w+) TO authenticated/g,
      ),
    ];
    expect(own.map((m) => m[2])).toEqual(["SELECT", "INSERT", "UPDATE", "DELETE"]);
  });

  it("holds every photo to the rules in a trigger: pending, attested, its own file, no self-approval, eight at most", () => {
    const g = sql().split("FUNCTION public.directory_profile_photos_guard()")[1].split("$fn$;")[0];
    expect(g).toMatch(
      /IF NEW\.rights_attested_at IS NULL THEN\s+RAISE EXCEPTION 'Confirm you took these photos/,
    );
    expect(g).toMatch(/NEW\.rights_attested_at := now\(\);/);
    expect(g).toMatch(
      /NEW\.status := 'pending';\s+NEW\.moderated_by := NULL;\s+NEW\.moderated_at := NULL;/,
    );
    expect(g).toMatch(/NEW\.path IS DISTINCT FROM OLD\.path/);
    expect(g).toMatch(
      /AND NOT _moderator THEN\s+RAISE EXCEPTION 'Only a HoundStack moderator can approve or reject a photo'/,
    );
    // New words go back for review.
    expect(g).toMatch(
      /IF NEW\.alt IS DISTINCT FROM OLD\.alt AND NOT _moderator THEN\s+NEW\.status := 'pending';/,
    );
    // The eight: pending and approved count, rejected do not, under a lock.
    expect(g).toMatch(
      /pg_advisory_xact_lock\(hashtext\('directory_profile_photos:' \|\| NEW\.organization_id::text\)\)/,
    );
    expect(g).toMatch(/AND status <> 'rejected'/);
    expect(g).toMatch(/IF _n >= 8 THEN/);
    expect(DIRECTORY_PHOTOS_MAX).toBe(8);
    // The flag is not trusted alone: the caller is also a platform admin
    // (or the service role / table owner, which has no auth.uid()).
    expect(g).toMatch(
      /_moderator boolean := COALESCE\(current_setting\('app\.directory_photo_moderator', true\), ''\) = '1'\s+AND \(auth\.uid\(\) IS NULL OR public\.is_platform_admin\(auth\.uid\(\)\)\);/,
    );
    expect(readFileSync(PROOF, "utf8")).toMatch(/mutation reproduces: trusting the flag alone/);
    // The moderator flag is set in exactly one place: the moderator's function.
    const sets = [...sql().matchAll(/set_config\('app\.directory_photo_moderator', '1', true\)/g)];
    expect(sets).toHaveLength(1);
    const mod = sql().split("FUNCTION public.moderate_directory_photo(")[1].split("$fn$;")[0];
    expect(mod.indexOf("public.is_platform_admin(auth.uid())")).toBeLessThan(
      mod.indexOf("set_config('app.directory_photo_moderator', '1', true)"),
    );
    expect(sql()).toMatch(
      /REVOKE ALL ON FUNCTION public\.directory_profile_photos_guard\(\) FROM PUBLIC, anon, authenticated;/,
    );
  });

  it("keeps the queue and the decision to platform admins, as the review queue does", () => {
    const s = sql();
    for (const fn of ["directory_photo_queue(", "moderate_directory_photo("]) {
      const body = s.split(`FUNCTION public.${fn}`)[1].split("$fn$;")[0];
      expect(body).toMatch(
        /IF auth\.uid\(\) IS NULL OR NOT public\.is_platform_admin\(auth\.uid\(\)\) THEN/,
      );
    }
    expect(s).toMatch(
      /REVOKE ALL ON FUNCTION public\.directory_photo_queue\(text\) FROM PUBLIC, anon;/,
    );
    expect(s).toMatch(
      /REVOKE ALL ON FUNCTION public\.moderate_directory_photo\(uuid, boolean\) FROM PUBLIC, anon;/,
    );
    const mod = s.split("FUNCTION public.moderate_directory_photo(")[1].split("$fn$;")[0];
    expect(mod).toMatch(/moderated_by = auth\.uid\(\),\s+moderated_at = now\(\)/);
  });

  it("keeps the photo lookup to the service role, read through the view", () => {
    const s = sql();
    expect(s).toMatch(
      /REVOKE ALL ON FUNCTION public\.directory_photo_object\(text, text\) FROM PUBLIC, anon, authenticated;/,
    );
    expect(s).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.directory_photo_object\(text, text\) TO service_role;/,
    );
    const body = s.split("FUNCTION public.directory_photo_object(")[1].split("$fn$;")[0];
    expect(body).toMatch(/FROM public\.directory_public_listings v/);
    expect(body).toMatch(/AND ph\.status = 'approved'/);
  });
});

// ── The public contract ──────────────────────────────────────────────────────
describe("the public contract", () => {
  it("is the view's columns, in order, and nothing else", () => {
    expect(viewColumns(view())).toEqual([...PHOTO_ERA_FIELDS]);
    expect(sql()).toMatch(
      /IF _cols IS DISTINCT FROM ARRAY\['slug', 'display_name', 'logo_url', 'bio', 'service_lines',\s+'coverage_zips', 'coverage_cities', 'services', 'published_at',\s+'tagline', 'highlights', 'areas',\s+'books_online', 'booking_policy_text', 'book_path',\s+'photos'\]/,
    );
  });

  it("drops no existing column: step 7's view is a prefix of this one, expression for expression", () => {
    const before = viewOf(
      codeOnly(
        read(
          "supabase/migrations/20261112100000_a-directory-listing-says-which-services-book-online.sql",
        ),
      ),
    );
    const first = viewColumns(before);
    expect(first).toHaveLength(15);
    expect(viewColumns(view()).slice(0, 15)).toEqual(first);
    expect(viewColumns(view()).slice(15)).toEqual(["photos"]);
    // The fifteen are the same SQL, byte for byte, once photos is taken out.
    const without = view().replace(
      /,\n\s+COALESCE\(\(\n\s+SELECT jsonb_agg\(jsonb_build_object\(\n\s+'url'[\s\S]*?AS photos/,
      "",
    );
    expect(without.replace(/\s+/g, " ")).toBe(before.replace(/\s+/g, " "));
  });

  it("names exactly the allowlisted keys for a photo, approved only, as a HoundStack path", () => {
    const e = photosExpr();
    expect([...e.matchAll(/'([a-z_]+)', /g)].map((m) => m[1])).toEqual([...PUBLIC_PHOTO_FIELDS]);
    expect(e).toMatch(/AND ph\.status = 'approved'/);
    expect(e).toMatch(
      /'url', '\/d\/' \|\| p\.slug \|\| '\/photos\/' \|\| left\(md5\('directory-photo:' \|\| ph\.id::text\), 16\)/,
    );
    expect(e).toMatch(/ORDER BY ph\.position, ph\.created_at/);
    // Never the path, the bucket, an id or a credit.
    expect(e).not.toMatch(
      /ph\.path|directory-photos|storage|organization_id'|'id'|credit|pexels|photo by/i,
    );
    expect(view()).toMatch(/WHERE p\.published\s+AND o\.deleted_at IS NULL/);
  });

  it("is the list the proof expects, key for key", () => {
    const proof = readFileSync(PROOF, "utf8");
    const keys = /_keys IS DISTINCT FROM ARRAY\[([^\]]+)\]/.exec(proof)![1];
    expect([...keys.matchAll(/'([a-z_]+)'/g)].map((m) => m[1])).toEqual(
      [...PHOTO_ERA_FIELDS].sort(),
    );
    const ph = /_ph IS DISTINCT FROM ARRAY\[([^\]]+)\]/.exec(proof)![1];
    expect([...ph.matchAll(/'([a-z_]+)'/g)].map((m) => m[1])).toEqual(
      [...PUBLIC_PHOTO_FIELDS].sort(),
    );
  });

  it("is what the e2e contract against a real stack expects", () => {
    const e2e = read("tests/e2e/a-quote-from-mypets-lands-in-the-test-org.spec.ts");
    const list = /const PUBLIC_FIELDS = \[([^\]]+)\]/.exec(e2e)![1];
    expect([...list.matchAll(/"([a-z_]+)"/g)].map((m) => m[1])).toEqual(
      [...PUBLIC_LISTING_FIELDS].sort(),
    );
  });

  // AC2.1, on this side: a TEST profile with three approved photos and one
  // pending one comes out of the reader as exactly the three, with alt.
  it("toDirectoryListings keeps url, alt and position of each photo the view could have made, and drops the rest", () => {
    const slug = "qa-test-882";
    const key = (n: number) => `/d/${slug}/photos/${String(n).repeat(16)}`;
    const [l] = toDirectoryListings([
      {
        slug,
        display_name: "QA TEST 882",
        logo_url: null,
        bio: null,
        service_lines: ["dog_walking"],
        coverage_zips: ["48201"],
        coverage_cities: [],
        services: [],
        published_at: null,
        tagline: null,
        highlights: [],
        areas: [],
        books_online: false,
        booking_policy_text: null,
        book_path: null,
        photos: [
          { url: key(2), alt: "Clean back lawn", position: 1, id: "leak", path: "org/leak.jpg" },
          {
            url: key(1),
            alt: "Gate latched after a visit",
            position: 0,
            credit: "Photo by Someone on Pexels",
          },
          { url: key(3), alt: "Our van at the curb", position: 2, status: "approved" },
          // Not something the view makes for this listing:
          { url: "https://example.test/x.jpg", alt: "Elsewhere", position: 3 },
          { url: `/d/qa-test-882b/photos/${"4".repeat(16)}`, alt: "Another listing", position: 4 },
          { url: key(5), alt: "", position: 5 },
          { url: key(6), alt: "No position" },
          "junk",
        ],
        organization_id: "leak",
      },
    ]);
    expect(Object.keys(l).sort()).toEqual([...PUBLIC_LISTING_FIELDS].sort());
    expect(l.photos.map((p) => p.alt)).toEqual([
      "Gate latched after a visit",
      "Clean back lawn",
      "Our van at the curb",
    ]);
    for (const p of l.photos) {
      expect(Object.keys(p).sort()).toEqual([...PUBLIC_PHOTO_FIELDS].sort());
      expect(isDirectoryPhotoUrl(p.url, slug)).toBe(true);
    }
    expect(JSON.stringify(l)).not.toMatch(/leak|Photo by|Pexels|credit|status/i);
  });

  it("toDirectoryListings reads a row from before step 5b as no photos", () => {
    const [l] = toDirectoryListings([
      {
        slug: "old-row",
        display_name: "Old",
        services: [],
        service_lines: [],
        coverage_zips: [],
        coverage_cities: [],
      },
    ]);
    expect(l.photos).toEqual([]);
  });
});

// ── Moderation states ────────────────────────────────────────────────────────
describe("the moderation states", () => {
  it("are pending, approved and rejected, the database's three", () => {
    expect([...DIRECTORY_PHOTO_STATUSES]).toEqual(["pending", "approved", "rejected"]);
    expect(sql()).toMatch(/status IN \('pending', 'approved', 'rejected'\)/);
  });

  it("count toward the eight when pending or approved, never when rejected", () => {
    expect(countsTowardPhotoLimit("pending")).toBe(true);
    expect(countsTowardPhotoLimit("approved")).toBe(true);
    expect(countsTowardPhotoLimit("rejected")).toBe(false);
  });

  it("tell the owner in plain words which ones show", () => {
    expect(DIRECTORY_PHOTO_STATUS_LABEL).toEqual({
      pending: "Waiting for review",
      approved: "Approved, shown on your listing",
      rejected: "Not approved, not shown",
    });
  });

  it("are all three offered in the queue, which only a moderator can read or change", () => {
    const page = read("src/routes/platform.directory-photos.tsx");
    expect(page).toMatch(/createFileRoute\("\/platform\/directory-photos"\)/);
    expect(page).toMatch(/DIRECTORY_PHOTO_STATUSES\.map/);
    expect(page).toMatch(/pending: "Waiting",\s+approved: "Approved",\s+rejected: "Rejected",/);
    expect(read("src/routes/platform.tsx")).toMatch(/to: "\/platform\/directory-photos"/);
    const fns = read("src/lib/directory-photos.functions.ts");
    for (const name of ["listDirectoryPhotoQueue", "moderateDirectoryPhoto"]) {
      const body = fns.split(`export const ${name}`)[1].split("export const")[0];
      expect(body.indexOf("assertModerator(context.supabase, context.userId)")).toBeGreaterThan(-1);
      expect(body.indexOf("assertModerator(")).toBeLessThan(body.indexOf(".rpc("));
      expect(body).not.toMatch(/supabaseAdmin/);
    }
    // The page never receives a storage path.
    const queue = fns.split("export const listDirectoryPhotoQueue")[1].split("export const")[0];
    expect(queue).toMatch(/list\.map\(\(\{ path, \.\.\.r \}\)/);
  });
});

// ── The upload ───────────────────────────────────────────────────────────────
describe("the upload", () => {
  const ORG = "08820000-0000-4000-8000-0000000000aa";
  const FILE = "a8820000-0000-4000-8000-000000000001";

  it("asks for the attestation word for word, and shows it in Settings", () => {
    expect(DIRECTORY_PHOTO_ATTESTATION).toBe(
      "I took these or have the rights to use them, and they are not AI-generated",
    );
    const ui = read("src/components/directory/DirectoryPhotosSettings.tsx");
    expect(ui).toMatch(/\{DIRECTORY_PHOTO_ATTESTATION\}/);
    expect(ui).toMatch(
      /const ready = !!file && !fileProblem && !photoAltProblem\(alt\) && attested && !!folder;/,
    );
    expect(read("src/routes/_authenticated/settings.directory.tsx")).toMatch(
      /<DirectoryPhotosSettings disabled=\{!canEdit\} \/>/,
    );
  });

  it("is refused without the attestation, without alt, or with more than 140 characters of it", () => {
    const ok = {
      path: directoryPhotoPath(ORG, FILE, "image/jpeg"),
      alt: "  A latched gate  ",
      position: 0,
      attested: true,
    };
    expect(addDirectoryPhotoSchema.parse(ok).alt).toBe("A latched gate");
    expect(addDirectoryPhotoSchema.safeParse({ ...ok, attested: false }).success).toBe(false);
    expect(addDirectoryPhotoSchema.safeParse({ ...ok, attested: undefined }).success).toBe(false);
    expect(addDirectoryPhotoSchema.safeParse({ ...ok, alt: "   " }).success).toBe(false);
    expect(addDirectoryPhotoSchema.safeParse({ ...ok, alt: "x".repeat(141) }).success).toBe(false);
    expect(addDirectoryPhotoSchema.safeParse({ ...ok, alt: "x".repeat(140) }).success).toBe(true);
    expect(photoAltProblem("")).toMatch(/Describe the photo/);
    expect(photoAltProblem("x".repeat(141))).toMatch(/140 characters/);
    expect(photoAltProblem("A latched gate")).toBeNull();
  });

  it("goes only into the business's own folder, as JPEG, PNG or WebP under 5 MB", () => {
    expect(directoryPhotoPath(ORG, FILE, "image/png")).toBe(`${ORG}/${FILE}.png`);
    expect(isDirectoryPhotoPath(`${ORG}/${FILE}.jpg`, ORG)).toBe(true);
    expect(isDirectoryPhotoPath(`${ORG}/${FILE}.jpg`, "08820000-0000-4000-8000-0000000000bb")).toBe(
      false,
    );
    expect(isDirectoryPhotoPath(`${ORG}/../${FILE}.jpg`, ORG)).toBe(false);
    expect(isDirectoryPhotoPath(`${ORG}/${FILE}.gif`, ORG)).toBe(false);
    expect(photoFileProblem({ type: "image/heic", size: 1000 })).toMatch(/JPEG, PNG or WebP/);
    expect(photoFileProblem({ type: "image/jpeg", size: 5 * 1024 * 1024 + 1 })).toMatch(
      /under 5 MB/,
    );
    expect(photoFileProblem({ type: "image/webp", size: 1000 })).toBeNull();
    const fns = read("src/lib/directory-photos.functions.ts");
    const add = fns.split("export const addMyDirectoryPhoto")[1].split("export const")[0];
    expect(add.indexOf('if (role !== "owner")')).toBeLessThan(
      add.indexOf("isDirectoryPhotoPath(data.path, orgId)"),
    );
    expect(add).not.toMatch(/supabaseAdmin|status:|moderated/);
  });

  it("lets an owner write photos on their own client only, never the service role", () => {
    const fns = read("src/lib/directory-photos.functions.ts");
    for (const name of [
      "getMyDirectoryPhotos",
      "addMyDirectoryPhoto",
      "updateMyDirectoryPhoto",
      "removeMyDirectoryPhoto",
    ]) {
      const body = fns.split(`export const ${name}`)[1].split("export const")[0];
      expect(body, name).toMatch(/role !== "owner"/);
      expect(body, name).not.toMatch(/supabaseAdmin/);
    }
  });
});

// ── What a visitor fetches ───────────────────────────────────────────────────
describe("the photo URL", () => {
  it("is a public route that stays in the browser", () => {
    const route = read("src/routes/d.$slug.photos.$key.ts");
    expect(route).toMatch(/createFileRoute\("\/d\/\$slug\/photos\/\$key"\)/);
    expect(route).toMatch(/servePublicDirectoryPhoto\(params\.slug, params\.key\)/);
    expect(STAYS_IN_BROWSER["/d"]).toBeTruthy();
  });

  it("answers 404, without asking the database, for a slug or key the view could not have made", async () => {
    for (const [slug, key] of [
      ["Not A Slug!", "0".repeat(16)],
      ["qa-test-882", "short"],
      ["qa-test-882", "../../etc/passwd"],
      ["qa-test-882", "Z".repeat(16)],
    ]) {
      const r = await servePublicDirectoryPhoto(slug, key);
      expect(r.status).toBe(404);
      expect(r.headers.get("Cache-Control")).toBe("no-store");
    }
    expect(isDirectoryPhotoKey("0123456789abcdef")).toBe(true);
  });

  it("serves the bytes of an approved photo only, never a redirect or signed URL that would carry the path", () => {
    const fns = read("src/lib/directory-photos.functions.ts");
    const serve = fns.split("export async function servePublicDirectoryPhoto")[1];
    expect(serve).toMatch(/rpc\("directory_photo_object"/);
    expect(serve).toMatch(/\.download\(path\)/);
    expect(serve).not.toMatch(/createSignedUrl|status: 30[12]|Location/);
    expect(serve).toMatch(
      /"Cache-Control": `public, max-age=\$\{PUBLIC_PHOTO_MAX_AGE\}, s-maxage=\$\{PUBLIC_PHOTO_MAX_AGE\}`/,
    );
  });
});

// ── No location leaves the owner's phone ─────────────────────────────────────
describe("photo metadata", () => {
  const ascii = (t: string) => [...t].map((c) => c.charCodeAt(0));
  const be16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
  const be32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
  const le32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
  const has = (b: Uint8Array, t: string) => Buffer.from(b).includes(Buffer.from(t));
  const seg = (marker: number, body: number[]) => [0xff, marker, ...be16(body.length + 2), ...body];

  it("drops EXIF (and its GPS), XMP and comments from a JPEG, keeping JFIF, ICC and the scan", () => {
    const jpeg = new Uint8Array([
      0xff,
      0xd8,
      ...seg(0xe0, ascii("JFIF\0keep")),
      ...seg(0xe1, ascii("Exif\0\0GPSLatitude 42.33")),
      ...seg(0xe1, ascii("http://ns.adobe.com/xap/1.0/ xmp")),
      ...seg(0xe2, ascii("ICC_PROFILE\0keep")),
      ...seg(0xfe, ascii("a comment")),
      ...seg(0xdb, [0, 1, 2, 3]),
      0xff,
      0xda,
      ...be16(4),
      9,
      9,
      7,
      7,
      0xff,
      0xd9,
    ]);
    const out = stripImageMetadata(jpeg, "image/jpeg")!;
    expect(out).not.toBeNull();
    for (const gone of ["Exif", "GPSLatitude", "xap", "a comment"])
      expect(has(out, gone), gone).toBe(false);
    for (const kept of ["JFIF", "ICC_PROFILE"]) expect(has(out, kept), kept).toBe(true);
    // Everything from the start of scan on is byte for byte the same.
    const sos = jpeg.indexOf(0xda, 4) - 1;
    expect(Buffer.from(out.subarray(out.length - (jpeg.length - sos)))).toEqual(
      Buffer.from(jpeg.subarray(sos)),
    );
  });

  it("drops eXIf and text chunks from a PNG and WebP's EXIF and XMP, clearing their flags", () => {
    const chunk = (type: string, data: number[]) => [
      ...be32(data.length),
      ...ascii(type),
      ...data,
      0,
      0,
      0,
      0,
    ];
    const png = new Uint8Array([
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
      ...chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]),
      ...chunk("eXIf", ascii("GPS here")),
      ...chunk("tEXt", ascii("Author\0someone")),
      ...chunk("IDAT", [1, 2, 3]),
      ...chunk("IEND", []),
    ]);
    const p = stripImageMetadata(png, "image/png")!;
    expect(has(p, "GPS here")).toBe(false);
    expect(has(p, "someone")).toBe(false);
    expect(has(p, "IDAT")).toBe(true);
    expect(has(p, "IEND")).toBe(true);

    const wchunk = (id: string, data: number[]) => [
      ...ascii(id),
      ...le32(data.length),
      ...data,
      ...(data.length & 1 ? [0] : []),
    ];
    const body = [
      ...ascii("WEBP"),
      ...wchunk("VP8X", [0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      ...wchunk("VP8 ", [1, 2, 3, 4]),
      ...wchunk("EXIF", ascii("GPS there")),
      ...wchunk("XMP ", ascii("<x:xmpmeta/>")),
    ];
    const webp = new Uint8Array([...ascii("RIFF"), ...le32(body.length), ...body]);
    const w = stripImageMetadata(webp, "image/webp")!;
    expect(has(w, "GPS there")).toBe(false);
    expect(has(w, "xmpmeta")).toBe(false);
    expect(has(w, "VP8 ")).toBe(true);
    // The RIFF size is right, and VP8X no longer claims EXIF or XMP.
    expect(new DataView(w.buffer, w.byteOffset).getUint32(4, true)).toBe(w.length - 8);
    expect(w[20] & 0x0c).toBe(0);
  });

  it("serves nothing it cannot parse", () => {
    expect(stripImageMetadata(new Uint8Array([1, 2, 3, 4]), "image/jpeg")).toBeNull();
    expect(
      stripImageMetadata(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]), "image/jpeg"),
    ).toBeNull();
    expect(stripImageMetadata(new Uint8Array(8), "image/png")).toBeNull();
    expect(stripImageMetadata(new Uint8Array(12), "image/webp")).toBeNull();
  });

  it("is stripped on the server for every photo served, and redrawn in the browser before every upload", () => {
    const fns = read("src/lib/directory-photos.functions.ts");
    const serve = fns.split("export async function servePublicDirectoryPhoto")[1];
    expect(serve).toMatch(/const clean = stripImageMetadata\(/);
    expect(serve).toMatch(/if \(!clean\) \{[\s\S]*?return notFound\(\);/);
    expect(serve).toMatch(/new Response\(clean,/);
    const ui = read("src/components/directory/DirectoryPhotosSettings.tsx");
    expect(ui).toMatch(/reencodeDirectoryPhoto\(file\)/);
    // Not compressImage, which uploads small files untouched.
    expect(ui).not.toMatch(/compressImage/);
    const re = read("src/lib/directory-photo-reencode.ts");
    expect(re).toMatch(/canvas\.toBlob\(res, "image\/jpeg", QUALITY\)/);
    expect(re).not.toMatch(/SKIP_UNDER_BYTES|passthrough/);
  });
});

describe("a deleted business", () => {
  it("takes its directory photo files with it, through the account-deletion job", () => {
    expect(ORG_STORAGE_BUCKETS).toContain("directory-photos");
    // A database the migration has not reached yet has no bucket; the job
    // reads that as nothing to delete rather than failing.
    expect(read("src/lib/account-deletion.server.ts")).toMatch(
      /if \(error && \/bucket not found\/i\.test\(error\.message\)\) return out;/,
    );
    expect(sql()).not.toMatch(/DELETE FROM storage\.objects/);
  });
});

// ── No credit line, no em dash ───────────────────────────────────────────────
describe("the words", () => {
  const FILES = [
    "src/components/directory/DirectoryPhotosSettings.tsx",
    "src/routes/platform.directory-photos.tsx",
    "src/lib/directory-photos.functions.ts",
    "src/routes/d.$slug.photos.$key.ts",
    "src/lib/directory-photo-reencode.ts",
  ];

  it("render no credit line anywhere: Settings, /platform, the server or the view", () => {
    for (const f of FILES) {
      const code = read(f)
        .split("\n")
        .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*"))
        .join("\n");
      expect(code, f).not.toMatch(/photo by|pexels|unsplash|credit|photographer|licen[cs]e/i);
    }
    expect(view()).not.toMatch(/photo by|pexels|credit|photographer|licen[cs]e/i);
  });

  it("use no em or en dash in the step 5b copy", () => {
    for (const f of FILES) expect(read(f), f).not.toMatch(/[–—]/);
  });
});

// ── The proof, in a real database ───────────────────────────────────────────
const DB_URL =
  process.env.WEBHOOKS_PROOF_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54422/postgres";

function findPsql(): string | null {
  for (const p of [
    "psql",
    "/opt/homebrew/opt/libpq/bin/psql",
    "/opt/homebrew/opt/postgresql@17/bin/psql",
    "/usr/local/opt/libpq/bin/psql",
  ]) {
    const r = spawnSync(p, ["--version"], { encoding: "utf8" });
    if (r.status === 0) return p;
  }
  return null;
}

const psql = findPsql();
const reachable =
  !!psql &&
  spawnSync(psql, [DB_URL, "-XAtc", "select 1"], {
    encoding: "utf8",
    timeout: 5_000,
  }).stdout?.trim() === "1";

if (!reachable) {
  console.warn(
    `\n  SKIPPED: the ${NAME} proofs did NOT run. ${psql ? `No database answered at ${DB_URL}.` : "psql was not found."}\n` +
      "  Start the local stack (supabase start) or set WEBHOOKS_PROOF_DB_URL to run them.\n",
  );
}

describe.skipIf(!reachable)("a directory photo waits for a moderator, in a real database", () => {
  it("has the files it runs", () => {
    expect(existsSync(MIGRATION)).toBe(true);
    expect(existsSync(PROOF)).toBe(true);
  });

  it("attestation, pending, no self-approval, the queue, three approved of four, AC2.4, the bucket, the lookup, rejected, the eight, and both mutations reproduce", () => {
    // The proof re-applies the photo migration, whose CREATE OR REPLACE VIEW
    // cannot drop the two columns 20261118010000 (#969) appended. On a database
    // that already has them the proof runs in its other mode: no replay, it
    // checks the schema as built from every migration.
    const hasLaterColumns =
      spawnSync(
        psql!,
        [
          DB_URL,
          "-XAtc",
          "select 1 from information_schema.columns where table_schema='public' and table_name='directory_public_listings' and column_name='public_email'",
        ],
        { encoding: "utf8", timeout: 5_000 },
      ).stdout?.trim() === "1";
    const r = spawnSync(
      psql!,
      [DB_URL, "-X", ...(hasLaterColumns ? [] : ["-v", `migration=${MIGRATION}`]), "-f", PROOF],
      {
        encoding: "utf8",
        timeout: 300_000,
      },
    );
    const out = `${r.stdout}\n${r.stderr}`;
    expect(r.status, out).toBe(0);
    expect(out).not.toMatch(/PROOF FAILED|PROOF INCONCLUSIVE/);
    expect(out).toMatch(/ALL DIRECTORY PHOTO PROOFS PASSED/);
  });
});
