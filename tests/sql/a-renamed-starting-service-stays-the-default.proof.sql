-- A renamed starting service stays the default (#1030), proved against a real
-- Postgres. Shared by the local Vitest runner and CI's database job (through
-- supabase/proofs/20261128120000-a-renamed-starting-service-stays-the-default.sql).
-- It takes the database back to before 20261128120000 with that file's own
-- rollback, makes a business, runs the migration over it, and ends in
-- ROLLBACK: nothing is left behind.
\set ON_ERROR_STOP on
SET client_min_messages TO warning;
DO $turn$ BEGIN PERFORM pg_advisory_lock(hashtext('houndstack.proof')); END $turn$;
BEGIN;

-- ── Before: where a live database stands today (this also runs the rollback) ─
\ir ../../supabase/rollback/20261128120000_a-renamed-starting-service-stays-the-default.down.sql

SET LOCAL app.allow_protected_org_write = '1';
INSERT INTO auth.users (id, email) VALUES
  ('f0000000-0000-4000-8000-000000103001', 'owner@starter.proof.invalid');
INSERT INTO public.organizations (id, name, service_lines, slug, public_signup_enabled) VALUES
  ('0a000000-0000-4000-8000-000000103000', 'Starter Proof', '{pet_waste}', 'starter-proof-1030', true),
  ('0b000000-0000-4000-8000-000000103000', 'Starter Proof Renamed Before', '{pet_waste}', 'starter-proof-1030-b', true);
INSERT INTO public.user_roles (user_id, organization_id, role) VALUES
  ('f0000000-0000-4000-8000-000000103001', '0a000000-0000-4000-8000-000000103000', 'owner');
SET LOCAL app.allow_protected_org_write = '';
INSERT INTO public.staff (id, organization_id, user_id, role, display_name, active) VALUES
  ('5a000000-0000-4000-8000-000000103001', '0a000000-0000-4000-8000-000000103000',
   'f0000000-0000-4000-8000-000000103001', 'owner', 'Proof Owner', true);
UPDATE public.services SET name = 'Yard cleanup'
 WHERE organization_id = '0b000000-0000-4000-8000-000000103000';

-- ── The migration, over those rows ──────────────────────────────────────────
\ir ../../supabase/migrations/20261128120000_a-renamed-starting-service-stays-the-default.sql

DO $backfill$
DECLARE
  _s public.services;
BEGIN
  SELECT * INTO STRICT _s FROM public.services
   WHERE organization_id = '0a000000-0000-4000-8000-000000103000';
  IF NOT _s.is_starter THEN RAISE EXCEPTION 'PROOF FAILED [backfill]: the seeded service was not flagged'; END IF;
  IF _s.updated_at IS DISTINCT FROM _s.created_at THEN
    RAISE EXCEPTION 'PROOF FAILED [backfill]: flagging counted as an owner edit (updated_at moved)';
  END IF;
  IF EXISTS (SELECT 1 FROM public.services
              WHERE organization_id = '0b000000-0000-4000-8000-000000103000' AND is_starter) THEN
    RAISE EXCEPTION 'PROOF FAILED [backfill]: a service renamed before the migration was flagged';
  END IF;
END
$backfill$;

-- An untouched, flagged starter is still replaced by an owner's own (#883).
SAVEPOINT untouched;
INSERT INTO public.services (organization_id, name, service_line)
VALUES ('0a000000-0000-4000-8000-000000103000', 'Weekly scoop', 'pet_waste');
DO $untouched$
BEGIN
  IF EXISTS (SELECT 1 FROM public.services
              WHERE organization_id = '0a000000-0000-4000-8000-000000103000'
                AND name = 'Pet waste removal') THEN
    RAISE EXCEPTION 'PROOF FAILED [untouched]: the backfill stopped #883 replacing an untouched starter';
  END IF;
END
$untouched$;
ROLLBACK TO SAVEPOINT untouched;

-- A zone with no price of its own, so the quote reads the default service.
INSERT INTO public.zones (organization_id, name, zip_codes, base_price_cents, per_dog_addl_cents)
VALUES ('0a000000-0000-4000-8000-000000103000', 'Proof zone', '{60601}', NULL, NULL);

-- ── As the owner, through RLS ───────────────────────────────────────────────
SELECT set_config('request.jwt.claims',
  json_build_object('sub', 'f0000000-0000-4000-8000-000000103001', 'role', 'authenticated', 'aal', 'aal1')::text, true);
SET LOCAL ROLE authenticated;

DO $owner$
DECLARE
  _org constant uuid := '0a000000-0000-4000-8000-000000103000';
  _starter uuid;
  _other uuid;
  _n integer;
BEGIN
  SELECT id INTO STRICT _starter FROM public.services WHERE organization_id = _org;
  UPDATE public.services SET name = 'Zebra scoop', base_price_cents = 2500 WHERE id = _starter;
  GET DIAGNOSTICS _n = ROW_COUNT;
  IF _n <> 1 THEN RAISE EXCEPTION 'PROOF FAILED [rename]: the owner could not rename the starter'; END IF;
  -- Sorts first by name, and asks to be the starter.
  INSERT INTO public.services (organization_id, name, service_line, price_unit, base_price_cents, is_starter)
  VALUES (_org, 'Aardvark scoop', 'pet_waste', 'visit', 9900, true)
  RETURNING id INTO _other;
  IF (SELECT is_starter FROM public.services WHERE id = _other) THEN
    RAISE EXCEPTION 'PROOF FAILED [api-insert]: the API made a second starter';
  END IF;
  UPDATE public.services SET is_starter = false WHERE id = _starter;
  UPDATE public.services SET is_starter = true WHERE id = _other;
  IF NOT (SELECT is_starter FROM public.services WHERE id = _starter)
     OR (SELECT is_starter FROM public.services WHERE id = _other) THEN
    RAISE EXCEPTION 'PROOF FAILED [api-update]: the API moved the flag';
  END IF;
END
$owner$;
RESET ROLE;

DO $quote$
DECLARE
  _cents integer;
BEGIN
  SELECT base_price_cents INTO STRICT _cents
    FROM public.public_quote('starter-proof-1030', '60601', 1, 'weekly');
  IF _cents <> 2500 THEN
    RAISE EXCEPTION 'PROOF FAILED [quote]: the renamed starter is not the default price, got %', _cents;
  END IF;
END
$quote$;

-- ── Mutation: without the flag, the default moves to the first name ─────────
UPDATE public.services SET is_starter = false
 WHERE organization_id = '0a000000-0000-4000-8000-000000103000';
DO $mutation$
DECLARE
  _cents integer;
BEGIN
  SELECT base_price_cents INTO STRICT _cents
    FROM public.public_quote('starter-proof-1030', '60601', 1, 'weekly');
  IF _cents <> 9900 THEN
    RAISE EXCEPTION 'INCONCLUSIVE [mutation]: removing the flag did not move the default, got %', _cents;
  END IF;
END
$mutation$;

ROLLBACK;
\echo 'ok: #1030 a renamed starting service stays the default; the API cannot move the flag'
