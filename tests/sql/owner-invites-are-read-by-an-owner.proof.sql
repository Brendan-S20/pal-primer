-- Owner invites are read by an owner, proved against a real Postgres. Run by
-- tests/owner-invites-are-read-by-an-owner.test.ts with :migration and
-- :rollback. One transaction, ROLLED BACK at the end, the migration
-- included. Each check prints "ok: ..." or raises "PROOF FAILED [...]".

\set ON_ERROR_STOP on
\set QUIET on
SET client_min_messages TO notice;

-- One proof at a time (tests/the-proofs-take-turns.test.ts).
DO $turn$ BEGIN PERFORM pg_advisory_lock(hashtext('houndstack.proof')); END $turn$;

BEGIN;

\i :migration
-- A second run changes nothing.
\i :migration

-- ── Fixture ─────────────────────────────────────────────────────────────────
SET LOCAL app.allow_protected_org_write = '1';
INSERT INTO auth.users (id, email) VALUES
  ('f0000000-0000-4000-8000-000000112901', 'owner@invites.proof.invalid'),
  ('f0000000-0000-4000-8000-000000112902', 'manager@invites.proof.invalid');
INSERT INTO public.organizations (id, name, timezone) VALUES
  ('0a000000-0000-4000-8000-000000112900', 'Invite Proof', 'America/Chicago');
INSERT INTO public.user_roles (user_id, organization_id, role) VALUES
  ('f0000000-0000-4000-8000-000000112901', '0a000000-0000-4000-8000-000000112900', 'owner'),
  ('f0000000-0000-4000-8000-000000112902', '0a000000-0000-4000-8000-000000112900', 'office_manager');
SET LOCAL app.allow_protected_org_write = '';
INSERT INTO public.staff (organization_id, user_id, role, display_name, active) VALUES
  ('0a000000-0000-4000-8000-000000112900', 'f0000000-0000-4000-8000-000000112901', 'owner', 'Owner', true),
  ('0a000000-0000-4000-8000-000000112900', 'f0000000-0000-4000-8000-000000112902', 'office_manager', 'Manager', true);

CREATE FUNCTION pg_temp.as_user(_uid text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
           json_build_object('sub', _uid, 'role', 'authenticated', 'aal', 'aal1')::text, true);
$$;

INSERT INTO public.org_invites (organization_id, email, role, token, created_at) VALUES
  ('0a000000-0000-4000-8000-000000112900', 'next@read.proof.invalid', 'owner', 'read-proof-owner', now() - interval '1 hour'),
  ('0a000000-0000-4000-8000-000000112900', 'tech@read.proof.invalid', 'tech', 'read-proof-tech', now() - interval '1 hour');

-- ── An office manager ───────────────────────────────────────────────────────
SELECT pg_temp.as_user('f0000000-0000-4000-8000-000000112902');
SET LOCAL ROLE authenticated;
DO $$
DECLARE _n int;
BEGIN
  IF (SELECT array_agg(token ORDER BY token) FROM public.org_invites
       WHERE organization_id = '0a000000-0000-4000-8000-000000112900')
     IS DISTINCT FROM ARRAY['read-proof-tech'] THEN
    RAISE EXCEPTION 'PROOF FAILED [manager reads]';
  END IF;
  RAISE NOTICE 'ok: an office manager reads other invites and no owner invite';

  UPDATE public.org_invites SET status = 'revoked' WHERE email = 'next@read.proof.invalid';
  GET DIAGNOSTICS _n = ROW_COUNT;
  IF _n <> 0 THEN RAISE EXCEPTION 'PROOF FAILED [manager updates unread]'; END IF;
  DELETE FROM public.org_invites WHERE email = 'next@read.proof.invalid';
  GET DIAGNOSTICS _n = ROW_COUNT;
  IF _n <> 0 THEN RAISE EXCEPTION 'PROOF FAILED [manager deletes unread]'; END IF;
  RAISE NOTICE 'ok: naming an owner invite reaches no row';

  UPDATE public.org_invites SET status = 'revoked' WHERE token = 'read-proof-tech';
  GET DIAGNOSTICS _n = ROW_COUNT;
  IF _n <> 1 THEN RAISE EXCEPTION 'PROOF FAILED [manager revokes tech]'; END IF;
  RAISE NOTICE 'ok: an office manager still revokes other invites';
END $$;
RESET ROLE;

-- ── An owner, and the server ────────────────────────────────────────────────
SELECT pg_temp.as_user('f0000000-0000-4000-8000-000000112901');
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.org_invites WHERE token = 'read-proof-owner' AND status = 'pending') <> 1 THEN
    RAISE EXCEPTION 'PROOF FAILED [owner reads]';
  END IF;
  RAISE NOTICE 'ok: an owner reads the owner invite, still pending';
END $$;
RESET ROLE;

SET LOCAL ROLE service_role;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.org_invites WHERE token = 'read-proof-owner') <> 1 THEN
    RAISE EXCEPTION 'PROOF FAILED [server reads]';
  END IF;
  RAISE NOTICE 'ok: the server still reads it by its token';
END $$;
RESET ROLE;

-- ── The invited person ──────────────────────────────────────────────────────
INSERT INTO auth.users (id, email, created_at) VALUES
  ('f0000000-0000-4000-8000-000000112903', 'next@read.proof.invalid', now());
SELECT pg_temp.as_user('f0000000-0000-4000-8000-000000112903');
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  IF public.accept_org_invite_for_current_user('read-proof-owner')
       IS DISTINCT FROM '0a000000-0000-4000-8000-000000112900'::uuid THEN
    RAISE EXCEPTION 'PROOF FAILED [accept]';
  END IF;
  RAISE NOTICE 'ok: the invited owner still accepts';
END $$;
RESET ROLE;

-- ── The rollback ────────────────────────────────────────────────────────────
\i :rollback
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'org_invites'
              AND policyname = 'an owner invite is read by an owner') THEN
    RAISE EXCEPTION 'PROOF FAILED [rollback]';
  END IF;
  RAISE NOTICE 'ok: the rollback drops the rule';
END $$;

\echo ALL OWNER-INVITE-READ PROOFS PASSED
ROLLBACK;
