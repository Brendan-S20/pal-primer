-- Owner invites come from an owner, proved against a real Postgres. Run by
-- tests/owner-invites-come-from-an-owner.test.ts with :migration and
-- :rollback. One transaction, ROLLED BACK at the end, the migration
-- included. Each check prints "ok: ..." or raises "PROOF FAILED [...]".

\set ON_ERROR_STOP on
\set QUIET on
SET client_min_messages TO notice;

-- One proof at a time (tests/the-proofs-take-turns.test.ts).
DO $turn$ BEGIN PERFORM pg_advisory_lock(hashtext('houndstack.proof')); END $turn$;

BEGIN;

-- This proves the write rules alone. The later read rule (20261130150000),
-- which also stops a non-owner revoking, has its own proof. Rolled back below.
DROP POLICY IF EXISTS "an owner invite is read by an owner" ON public.org_invites;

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

-- Runs one write and reports whether row-level security refused it. A write
-- that matches no row raises, so it cannot pass as allowed.
CREATE FUNCTION pg_temp.refused(_sql text) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE _n int;
BEGIN
  EXECUTE _sql;
  GET DIAGNOSTICS _n = ROW_COUNT;
  IF _n <> 1 THEN RAISE EXCEPTION 'PROOF FAILED [rows]: % rows for %', _n, _sql; END IF;
  RETURN false;
EXCEPTION WHEN insufficient_privilege THEN
  RETURN true;
END $$;

CREATE FUNCTION pg_temp.add(_token text, _role text) RETURNS text LANGUAGE sql AS $$
  SELECT format('INSERT INTO public.org_invites (organization_id, email, role, token) VALUES (%L, %L, %L, %L)',
    '0a000000-0000-4000-8000-000000112900', _token || '@invites.proof.invalid', _role, _token);
$$;

-- ── An owner ────────────────────────────────────────────────────────────────
SELECT pg_temp.as_user('f0000000-0000-4000-8000-000000112901');
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  IF pg_temp.refused(pg_temp.add('by-owner', 'owner')) THEN
    RAISE EXCEPTION 'PROOF FAILED [owner adds]';
  END IF;
  IF pg_temp.refused($q$UPDATE public.org_invites SET expires_at = now() + interval '14 days' WHERE token = 'by-owner'$q$) THEN
    RAISE EXCEPTION 'PROOF FAILED [owner renews]';
  END IF;
  RAISE NOTICE 'ok: an owner adds and renews an owner invite';
END $$;
RESET ROLE;

-- ── An office manager (holds manage_users) ──────────────────────────────────
SELECT pg_temp.as_user('f0000000-0000-4000-8000-000000112902');
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  IF NOT pg_temp.refused(pg_temp.add('by-manager', 'owner')) THEN
    RAISE EXCEPTION 'PROOF FAILED [manager adds owner]';
  END IF;
  RAISE NOTICE 'ok: an office manager cannot add an owner invite';

  IF pg_temp.refused(pg_temp.add('tech-by-manager', 'tech'))
     OR pg_temp.refused(pg_temp.add('office-by-manager', 'office_manager'))
     OR pg_temp.refused(pg_temp.add('dispatch-by-manager', 'dispatcher')) THEN
    RAISE EXCEPTION 'PROOF FAILED [manager adds others]';
  END IF;
  IF pg_temp.refused($q$UPDATE public.org_invites SET expires_at = now() + interval '14 days' WHERE token = 'tech-by-manager'$q$) THEN
    RAISE EXCEPTION 'PROOF FAILED [manager renews tech]';
  END IF;
  RAISE NOTICE 'ok: an office manager adds and renews every other role';

  IF NOT pg_temp.refused($q$UPDATE public.org_invites SET role = 'owner' WHERE token = 'tech-by-manager'$q$) THEN
    RAISE EXCEPTION 'PROOF FAILED [manager makes owner]';
  END IF;
  IF NOT pg_temp.refused($q$UPDATE public.org_invites SET email = 'other@invites.proof.invalid' WHERE token = 'by-owner'$q$) THEN
    RAISE EXCEPTION 'PROOF FAILED [manager edits owner invite]';
  END IF;
  RAISE NOTICE 'ok: an office manager cannot turn an invite into an owner invite or edit one';

  IF pg_temp.refused($q$UPDATE public.org_invites SET status = 'revoked' WHERE token = 'by-owner'$q$) THEN
    RAISE EXCEPTION 'PROOF FAILED [manager revokes]';
  END IF;
  IF NOT pg_temp.refused($q$UPDATE public.org_invites SET status = 'pending' WHERE token = 'by-owner'$q$) THEN
    RAISE EXCEPTION 'PROOF FAILED [manager reopens]';
  END IF;
  RAISE NOTICE 'ok: an office manager may revoke an owner invite and cannot reopen it';
END $$;
RESET ROLE;

-- ── The rollback ────────────────────────────────────────────────────────────
\i :rollback
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'org_invites'
              AND policyname LIKE 'an owner invite is %') THEN
    RAISE EXCEPTION 'PROOF FAILED [rollback]';
  END IF;
  RAISE NOTICE 'ok: the rollback drops both policies';
END $$;

\echo ALL OWNER-INVITE PROOFS PASSED
ROLLBACK;
