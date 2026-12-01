-- Invites are read signed-in or by the server, proved against a real
-- Postgres. Run by tests/invites-are-read-signed-in-or-by-the-server.test.ts
-- with :migration and :rollback. One transaction, ROLLED BACK at the end,
-- the migration included. Each check prints "ok: ..." or raises
-- "PROOF FAILED [...]".

\set ON_ERROR_STOP on
\set QUIET on
SET client_min_messages TO notice;

-- One proof at a time (tests/the-proofs-take-turns.test.ts).
DO $turn$ BEGIN PERFORM pg_advisory_lock(hashtext('houndstack.proof')); END $turn$;

BEGIN;

CREATE POLICY "proof anon only" ON public.org_invites FOR SELECT TO anon USING (false);

\i :migration
-- A second run changes nothing and still passes its own checks.
\i :migration

-- ── Fixture ─────────────────────────────────────────────────────────────────
SET LOCAL app.allow_protected_org_write = '1';
INSERT INTO auth.users (id, email) VALUES
  ('f0000000-0000-4000-8000-000000112911', 'owner@grants.proof.invalid');
INSERT INTO public.organizations (id, name, timezone) VALUES
  ('0a000000-0000-4000-8000-000000112910', 'Grant Proof', 'America/Chicago');
INSERT INTO public.user_roles (user_id, organization_id, role) VALUES
  ('f0000000-0000-4000-8000-000000112911', '0a000000-0000-4000-8000-000000112910', 'owner');
SET LOCAL app.allow_protected_org_write = '';
INSERT INTO public.staff (organization_id, user_id, role, display_name, active) VALUES
  ('0a000000-0000-4000-8000-000000112910', 'f0000000-0000-4000-8000-000000112911', 'owner', 'Owner', true);
INSERT INTO public.org_invites (organization_id, email, role, token, created_at) VALUES
  ('0a000000-0000-4000-8000-000000112910', 'join@grants.proof.invalid', 'tech', 'grant-proof-token', now() - interval '1 hour');
INSERT INTO auth.users (id, email, created_at) VALUES
  ('f0000000-0000-4000-8000-000000112912', 'join@grants.proof.invalid', now());

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'org_invites' AND policyname = 'proof anon only') THEN
    RAISE EXCEPTION 'PROOF FAILED [policy]';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'org_invites' AND policyname = 'org_invites_manage') THEN
    RAISE EXCEPTION 'PROOF FAILED [kept policy]';
  END IF;
  RAISE NOTICE 'ok: the anon-only policy is gone and the others stay';
END $$;

-- ── Signed out ──────────────────────────────────────────────────────────────
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SET LOCAL ROLE anon;
DO $$
DECLARE _sql text;
BEGIN
  FOREACH _sql IN ARRAY ARRAY[
    'SELECT id FROM public.org_invites',
    'INSERT INTO public.org_invites (organization_id, email, role, token) VALUES (gen_random_uuid(), ''a@b.invalid'', ''tech'', ''x'')',
    'UPDATE public.org_invites SET status = ''revoked''',
    'DELETE FROM public.org_invites'
  ] LOOP
    BEGIN
      EXECUTE _sql;
      RAISE EXCEPTION 'PROOF FAILED [anon]: allowed: %', _sql;
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLERRM NOT LIKE 'permission denied for table org_invites%' THEN
        RAISE EXCEPTION 'PROOF FAILED [anon]: refused for another reason: %', SQLERRM;
      END IF;
    END;
  END LOOP;
  RAISE NOTICE 'ok: signed out, the table is neither read nor written';
END $$;
RESET ROLE;

-- ── Signed in, and the server ───────────────────────────────────────────────
SELECT set_config('request.jwt.claims',
  '{"sub":"f0000000-0000-4000-8000-000000112911","role":"authenticated","aal":"aal1"}', true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.org_invites WHERE token = 'grant-proof-token') <> 1 THEN
    RAISE EXCEPTION 'PROOF FAILED [owner reads]';
  END IF;
  RAISE NOTICE 'ok: an owner still reads the business''s invitations';
END $$;
RESET ROLE;

SET LOCAL ROLE service_role;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.org_invites WHERE token = 'grant-proof-token') <> 1 THEN
    RAISE EXCEPTION 'PROOF FAILED [server reads]';
  END IF;
  RAISE NOTICE 'ok: the server still reads an invitation by its token';
END $$;
RESET ROLE;

SELECT set_config('request.jwt.claims',
  '{"sub":"f0000000-0000-4000-8000-000000112912","role":"authenticated","aal":"aal1"}', true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  IF public.accept_org_invite_for_current_user('grant-proof-token')
       IS DISTINCT FROM '0a000000-0000-4000-8000-000000112910'::uuid THEN
    RAISE EXCEPTION 'PROOF FAILED [accept]';
  END IF;
  RAISE NOTICE 'ok: the invited person still accepts';
END $$;
RESET ROLE;

-- ── The rollback ────────────────────────────────────────────────────────────
\i :rollback
DO $$ BEGIN
  IF NOT (has_table_privilege('anon', 'public.org_invites', 'SELECT')
      AND has_table_privilege('anon', 'public.org_invites', 'INSERT')
      AND has_table_privilege('anon', 'public.org_invites', 'UPDATE')
      AND has_table_privilege('anon', 'public.org_invites', 'DELETE'))
     OR has_table_privilege('anon', 'public.org_invites', 'TRUNCATE') THEN
    RAISE EXCEPTION 'PROOF FAILED [rollback]';
  END IF;
  RAISE NOTICE 'ok: the rollback restores the four grants and nothing more';
END $$;

\echo ALL INVITE-GRANT PROOFS PASSED
ROLLBACK;
