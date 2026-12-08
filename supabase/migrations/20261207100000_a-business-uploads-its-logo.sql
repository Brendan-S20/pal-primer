-- A business uploads its logo.
--
-- PROPOSED MIGRATION. File only: not applied to any live database by the
-- change that adds it. Goes after 20261206210000.
--
-- Until now organizations.logo_url could only be filled by pasting a web
-- address. This adds a bucket for the file itself; the column is unchanged
-- and keeps holding the address.
--
-- The bucket is PUBLIC: a logo is shown to people who are not signed in (the
-- signup form, emails, public listings), by a plain address that must not
-- expire. Anyone with the address can read the file. Listing and adding need
-- a signed-in person who holds manage_settings in the business whose id is
-- the first folder. There is no update or delete rule: each upload has a new
-- name, so an email already sent keeps its logo. Account deletion removes the
-- folder with the service role (ORG_STORAGE_BUCKETS).
--
-- PNG only, 2 MB: the app redraws whatever was chosen as a PNG of at most
-- 800 pixels a side. SVG is refused because it can carry script.
--
-- Until this runs the Branding page offers the web-address box only.
--
-- To undo (only once the bucket is empty and no organizations.logo_url points at it):
--   BEGIN;
--   SET LOCAL storage.allow_delete_query = 'true';
--   DROP POLICY IF EXISTS "org logos read" ON storage.objects;
--   DROP POLICY IF EXISTS "org logos upload" ON storage.objects;
--   DELETE FROM storage.buckets WHERE id = 'org-logos';
--   COMMIT;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('org-logos', 'org-logos', true, 2097152, ARRAY['image/png'])
ON CONFLICT (id) DO UPDATE SET public = true,
  file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

-- CASE, so a folder that is not a uuid is refused rather than raising.
DROP POLICY IF EXISTS "org logos read" ON storage.objects;
CREATE POLICY "org logos read" ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'org-logos'
    AND CASE
      WHEN (storage.foldername(name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN public.has_permission((SELECT auth.uid()), ((storage.foldername(name))[1])::uuid, 'manage_settings')
      ELSE false
    END
  );

DROP POLICY IF EXISTS "org logos upload" ON storage.objects;
CREATE POLICY "org logos upload" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'org-logos'
    AND CASE
      WHEN (storage.foldername(name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN public.has_permission((SELECT auth.uid()), ((storage.foldername(name))[1])::uuid, 'manage_settings')
      ELSE false
    END
  );

DO $verify$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'org-logos' AND public) THEN
    RAISE EXCEPTION 'the org-logos bucket is missing';
  END IF;
  IF (SELECT count(*) FROM pg_policies
       WHERE schemaname = 'storage' AND tablename = 'objects'
         AND policyname IN ('org logos read', 'org logos upload')) <> 2 THEN
    RAISE EXCEPTION 'the logo storage rules are missing';
  END IF;
END
$verify$;
