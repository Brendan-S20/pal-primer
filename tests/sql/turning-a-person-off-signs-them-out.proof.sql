-- Turning a person off signs them out (#1219).
-- Run by tests/turning-a-person-off-signs-them-out.proof.test.ts, which passes
-- the migration's path as :migration.
--
-- One transaction, ROLLED BACK at the end with the migration inside it.

\set ON_ERROR_STOP on
\set QUIET on
SET client_min_messages TO notice;

-- One proof at a time (tests/the-proofs-take-turns.test.ts).
DO $turn$ BEGIN PERFORM pg_advisory_lock(hashtext('houndstack.proof')); END $turn$;

BEGIN;

\i :migration

-- Business A: an owner, a tech, and a tech with a staff row still on at B.
-- (user_roles allows one business per login; staff rows are not held to that.)
SET LOCAL request.jwt.claims = '{"role":"service_role"}';
INSERT INTO auth.users (id, email) VALUES
  ('a2190000-0000-4000-8000-0000000000a1', 'owner-a@signout.proof.invalid'),
  ('a2190000-0000-4000-8000-0000000000a2', 'tech-a@signout.proof.invalid'),
  ('a2190000-0000-4000-8000-0000000000a3', 'both@signout.proof.invalid');
SET LOCAL app.allow_protected_org_write = '1';
INSERT INTO public.organizations (id, name) VALUES
  ('02190000-0000-4000-8000-0000000000aa', 'Sign Out Proof A'),
  ('02190000-0000-4000-8000-0000000000bb', 'Sign Out Proof B');
INSERT INTO public.user_roles (user_id, organization_id, role) VALUES
  ('a2190000-0000-4000-8000-0000000000a1', '02190000-0000-4000-8000-0000000000aa', 'owner'),
  ('a2190000-0000-4000-8000-0000000000a2', '02190000-0000-4000-8000-0000000000aa', 'tech'),
  ('a2190000-0000-4000-8000-0000000000a3', '02190000-0000-4000-8000-0000000000aa', 'tech');
SET LOCAL app.allow_protected_org_write = '';
-- Whatever staff rows the triggers above made, these are the ones under test.
DELETE FROM public.staff WHERE organization_id IN
  ('02190000-0000-4000-8000-0000000000aa', '02190000-0000-4000-8000-0000000000bb')
  AND user_id <> 'a2190000-0000-4000-8000-0000000000a1';
INSERT INTO public.staff (organization_id, user_id, display_name, role, active) VALUES
  ('02190000-0000-4000-8000-0000000000aa', 'a2190000-0000-4000-8000-0000000000a2', 'Tech', 'tech', true),
  ('02190000-0000-4000-8000-0000000000aa', 'a2190000-0000-4000-8000-0000000000a3', 'Both', 'tech', true),
  ('02190000-0000-4000-8000-0000000000bb', 'a2190000-0000-4000-8000-0000000000a3', 'Both', 'tech', true);

INSERT INTO auth.sessions (id, user_id, created_at, updated_at)
SELECT gen_random_uuid(), u, now(), now() FROM unnest(ARRAY[
  'a2190000-0000-4000-8000-0000000000a1',
  'a2190000-0000-4000-8000-0000000000a2',
  'a2190000-0000-4000-8000-0000000000a3']::uuid[]) AS u;
INSERT INTO auth.refresh_tokens (token, user_id, session_id, created_at, updated_at)
SELECT 'proof-1219-' || s.user_id, s.user_id::text, s.id, now(), now()
  FROM auth.sessions s WHERE s.user_id = 'a2190000-0000-4000-8000-0000000000a2';
INSERT INTO public.push_subscriptions (user_id, organization_id, native_token, platform) VALUES
  ('a2190000-0000-4000-8000-0000000000a1', '02190000-0000-4000-8000-0000000000aa', 'proof-1219-owner', 'ios'),
  ('a2190000-0000-4000-8000-0000000000a2', '02190000-0000-4000-8000-0000000000aa', 'proof-1219-tech', 'ios'),
  ('a2190000-0000-4000-8000-0000000000a3', '02190000-0000-4000-8000-0000000000aa', 'proof-1219-both-a', 'ios'),
  ('a2190000-0000-4000-8000-0000000000a3', '02190000-0000-4000-8000-0000000000bb', 'proof-1219-both-b', 'android');

CREATE FUNCTION pg_temp.has(_user text, OUT sessions int, OUT tokens text)
LANGUAGE sql AS $$
  SELECT (SELECT count(*)::int FROM auth.sessions WHERE user_id = _user::uuid),
         (SELECT coalesce(string_agg(native_token, ',' ORDER BY native_token), '')
            FROM public.push_subscriptions WHERE user_id = _user::uuid);
$$;

-- The owner turns both techs off in A, through the function the app calls.
SELECT set_config('request.jwt.claims',
  '{"sub":"a2190000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}', true) \gset
DO $off$
BEGIN
  PERFORM public.set_staff_active(id, false) FROM public.staff
   WHERE organization_id = '02190000-0000-4000-8000-0000000000aa'
     AND user_id <> 'a2190000-0000-4000-8000-0000000000a1';
END;
$off$;

DO $proof$
DECLARE r record;
BEGIN
  r := pg_temp.has('a2190000-0000-4000-8000-0000000000a2');
  IF r.sessions <> 0 OR r.tokens <> '' THEN
    RAISE EXCEPTION 'PROOF FAILED [off] % %', r.sessions, r.tokens;
  END IF;
  IF EXISTS (SELECT 1 FROM auth.refresh_tokens WHERE token LIKE 'proof-1219-%') THEN
    RAISE EXCEPTION 'PROOF FAILED [refresh token survived]';
  END IF;
  RAISE NOTICE 'ok: a person turned off keeps no session, refresh token or push registration';

  r := pg_temp.has('a2190000-0000-4000-8000-0000000000a3');
  IF r.sessions <> 1 OR r.tokens <> 'proof-1219-both-b' THEN
    RAISE EXCEPTION 'PROOF FAILED [other business] % %', r.sessions, r.tokens;
  END IF;
  RAISE NOTICE 'ok: somebody still on elsewhere stays signed in and loses this business''s device';

  r := pg_temp.has('a2190000-0000-4000-8000-0000000000a1');
  IF r.sessions <> 1 OR r.tokens <> 'proof-1219-owner' THEN
    RAISE EXCEPTION 'PROOF FAILED [bystander] % %', r.sessions, r.tokens;
  END IF;
  RAISE NOTICE 'ok: nobody else is touched';

  IF has_function_privilege('authenticated', 'public.tg_sign_out_a_turned_off_person()', 'EXECUTE') THEN
    RAISE EXCEPTION 'PROOF FAILED [callable]';
  END IF;
  RAISE NOTICE 'ok: nobody can call it directly';
END;
$proof$;

ROLLBACK;
