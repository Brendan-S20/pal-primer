-- Proof for 20261130120000: an invitation is accepted through its link.
-- Shows the earlier rule on 20261118030000's function first, then applies the
-- change. One transaction, ROLLED BACK. "ok: ..." or "PROOF FAILED".
\set ON_ERROR_STOP on
\set QUIET on
SET client_min_messages TO notice;
DO $turn$ BEGIN PERFORM pg_advisory_lock(hashtext('houndstack.proof')); END $turn$;
BEGIN;

-- ── Fixture ─────────────────────────────────────────────────────────────────
-- A  the inviting business, with its owner (1).
-- 2  an account made after its invitation, never on A's staff.
-- 3  an older account with a turned-off staff row in A (a teammate coming back).
SET LOCAL app.allow_protected_org_write = '1';
INSERT INTO auth.users (id, email, raw_user_meta_data, created_at) VALUES
  ('f0000000-0000-4000-8000-000000113a01', 'p1@link.proof.invalid', '{"display_name": "Owner"}', now() - interval '200 days'),
  ('f0000000-0000-4000-8000-000000113a02', 'p2@link.proof.invalid', '{"display_name": "Person 2"}', now()),
  ('f0000000-0000-4000-8000-000000113a03', 'p3@link.proof.invalid', '{"display_name": "Person 3"}', now() - interval '100 days');
INSERT INTO public.organizations (id, name, timezone) VALUES
  ('0a000000-0000-4000-8000-000000113a0a', 'Link Proof A', 'America/Detroit');
INSERT INTO public.user_roles (user_id, organization_id, role) VALUES
  ('f0000000-0000-4000-8000-000000113a01', '0a000000-0000-4000-8000-000000113a0a', 'owner');
SET LOCAL app.allow_protected_org_write = '';
INSERT INTO public.staff (organization_id, user_id, role, display_name, active) VALUES
  ('0a000000-0000-4000-8000-000000113a0a', 'f0000000-0000-4000-8000-000000113a01', 'owner', 'Owner', true),
  ('0a000000-0000-4000-8000-000000113a0a', 'f0000000-0000-4000-8000-000000113a03', 'tech', 'Person 3', false);
INSERT INTO public.org_invites (organization_id, email, role, token, created_at) VALUES
  ('0a000000-0000-4000-8000-000000113a0a', 'p2@link.proof.invalid', 'tech', 'link-proof-2', now() - interval '1 hour'),
  ('0a000000-0000-4000-8000-000000113a0a', 'p3@link.proof.invalid', 'tech', 'link-proof-3', now() - interval '1 hour');

-- accept as person _n with _token: 'joined', 'none', or the refusal text.
CREATE FUNCTION pg_temp.accept(_n int, _token text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE _org uuid;
BEGIN
  PERFORM set_config('request.jwt.claims',
            json_build_object('sub', 'f0000000-0000-4000-8000-000000113a0' || _n,
                              'role', 'authenticated', 'aal', 'aal1')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    _org := public.accept_org_invite_for_current_user(_token);
  EXCEPTION WHEN raise_exception THEN
    RESET ROLE;
    RETURN SQLERRM;
  END;
  RESET ROLE;
  RETURN CASE WHEN _org = '0a000000-0000-4000-8000-000000113a0a' THEN 'joined'
              WHEN _org IS NULL THEN 'none' ELSE 'other: ' || _org::text END;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.accept(int, text) TO authenticated;

SAVEPOINT fixture;

-- ── 1. The earlier rule, on 20261118030000's function ──────────────────────
\ir ../../supabase/migrations/20261118030000_an-invite-is-not-blocked-by-a-membership-that-is-over.sql
DO $$
DECLARE _r text := pg_temp.accept(2, NULL);
BEGIN
  IF _r <> 'joined' THEN
    RAISE EXCEPTION 'PROOF INCONCLUSIVE [earlier rule]: the old function gave "%"', _r;
  END IF;
  RAISE NOTICE 'ok: earlier rule: a newer account joined without the link';
END $$;
ROLLBACK TO SAVEPOINT fixture;

-- ── 2. The change ───────────────────────────────────────────────────────────
\ir ../../supabase/migrations/20261130120000_an-invitation-is-accepted-through-its-link.sql
DO $$
DECLARE _r text;
BEGIN
  _r := pg_temp.accept(2, NULL);
  IF _r NOT LIKE 'This email has a pending invitation. Open the link%' THEN
    RAISE EXCEPTION 'PROOF FAILED [no link]: got "%"', _r;
  END IF;
  IF EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = 'f0000000-0000-4000-8000-000000113a02') THEN
    RAISE EXCEPTION 'PROOF FAILED [no link]: a membership was written';
  END IF;
  RAISE NOTICE 'ok: without the link, an account that was never on the staff is sent to the link';

  _r := pg_temp.accept(2, 'link-proof-3');
  IF _r <> 'none' THEN RAISE EXCEPTION 'PROOF FAILED [other link]: got "%"', _r; END IF;
  RAISE NOTICE 'ok: another address''s link accepts nothing';

  _r := pg_temp.accept(2, 'link-proof-2');
  IF _r <> 'joined' THEN RAISE EXCEPTION 'PROOF FAILED [own link]: got "%"', _r; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.staff WHERE user_id = 'f0000000-0000-4000-8000-000000113a02'
                    AND organization_id = '0a000000-0000-4000-8000-000000113a0a'
                    AND active AND display_name = 'Person 2') THEN
    RAISE EXCEPTION 'PROOF FAILED [own link]: no active staff row with the typed name';
  END IF;
  RAISE NOTICE 'ok: with its own link the account joins, with the name it typed';

  _r := pg_temp.accept(3, NULL);
  IF _r <> 'joined' THEN RAISE EXCEPTION 'PROOF FAILED [coming back]: got "%"', _r; END IF;
  IF (SELECT count(*) FROM public.staff WHERE user_id = 'f0000000-0000-4000-8000-000000113a03') <> 1
     OR NOT EXISTS (SELECT 1 FROM public.staff WHERE user_id = 'f0000000-0000-4000-8000-000000113a03' AND active) THEN
    RAISE EXCEPTION 'PROOF FAILED [coming back]: not one staff row, turned back on';
  END IF;
  RAISE NOTICE 'ok: a teammate coming back still joins without the link, as the same staff row';
END $$;

ROLLBACK;
\echo ALL INVITATION LINK PROOFS PASSED
