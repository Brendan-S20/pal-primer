-- Proof for 20261202040000: the platform reads who signed in and who changed roles.
-- Applies the migration inside the transaction, shows a non-admin refused, anon
-- refused, no token or payload column, the role history written by the
-- trigger only, then removes the admin check and shows the fault reproduce.
-- One transaction, ROLLED BACK. "ok: ..." or "PROOF FAILED".
\set ON_ERROR_STOP on
\set QUIET on
SET client_min_messages TO notice;
DO $turn$ BEGIN PERFORM pg_advisory_lock(hashtext('houndstack.proof')); END $turn$;
BEGIN;

-- ── Fixture ─────────────────────────────────────────────────────────────────
-- 1 a platform admin   2 an owner of business A   3 a technician of A
INSERT INTO auth.users (id, email, raw_user_meta_data, created_at) VALUES
  ('f0000000-0000-4000-8000-000000114a01', 'p1@userlog.proof.invalid', '{"display_name": "Admin"}', now()),
  ('f0000000-0000-4000-8000-000000114a02', 'p2@userlog.proof.invalid', '{"display_name": "Owner"}', now()),
  ('f0000000-0000-4000-8000-000000114a03', 'p3@userlog.proof.invalid', '{"display_name": "Tech"}', now());
SET LOCAL app.allow_protected_org_write = '1';
INSERT INTO public.organizations (id, name, timezone) VALUES
  ('0a000000-0000-4000-8000-000000114a0a', 'User Log Proof A', 'America/Detroit');
INSERT INTO public.platform_admins (user_id) VALUES ('f0000000-0000-4000-8000-000000114a01');
SET LOCAL app.allow_protected_org_write = '';
INSERT INTO auth.audit_log_entries (instance_id, id, payload, created_at, ip_address) VALUES
  ('00000000-0000-0000-0000-000000000000', 'f0000000-0000-4000-8000-000000114b01',
   '{"action":"login","actor_id":"f0000000-0000-4000-8000-000000114a03","actor_username":"p3@userlog.proof.invalid","traits":{"provider":"email","refresh_token":"SECRET-TOKEN-114"}}', now(), '203.0.113.9'),
  ('00000000-0000-0000-0000-000000000000', 'f0000000-0000-4000-8000-000000114b02',
   '{"action":"token_refreshed","actor_id":"f0000000-0000-4000-8000-000000114a03","actor_username":"p3@userlog.proof.invalid"}', now(), '203.0.113.9');

\ir ../../supabase/migrations/20261202040000_the-platform-reads-who-signed-in-and-who-changed-roles.sql

-- as(n): act as person n, signed in.
CREATE FUNCTION pg_temp.as_person(_n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', format('f0000000-0000-4000-8000-000000114a%s', lpad(_n::text, 2, '0')), 'role', 'authenticated', 'aal', 'aal2')::text, true);
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.as_person(int) TO authenticated, anon;

DO $proof$
DECLARE _n int; _cols text; _refused boolean; _def text;
BEGIN
  -- 1. a signed-in non-admin is refused
  PERFORM pg_temp.as_person(2);
  SET LOCAL ROLE authenticated;
  _refused := false;
  BEGIN PERFORM * FROM public.platform_auth_log(); EXCEPTION WHEN insufficient_privilege THEN _refused := true; END;
  RESET ROLE;
  IF NOT _refused THEN RAISE EXCEPTION 'PROOF FAILED [non-admin]: a business owner read the sign-in log'; END IF;
  RAISE NOTICE 'ok: a business owner is refused';

  -- 2. anon cannot call it
  SET LOCAL ROLE anon;
  _refused := false;
  BEGIN PERFORM * FROM public.platform_auth_log(); EXCEPTION WHEN insufficient_privilege THEN _refused := true; END;
  RESET ROLE;
  IF NOT _refused THEN RAISE EXCEPTION 'PROOF FAILED [anon]: anon called the sign-in log'; END IF;
  RAISE NOTICE 'ok: anon is refused';

  -- 3. the admin reads sign-ins, not token refreshes; search is a plain substring
  PERFORM pg_temp.as_person(1);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO _n FROM public.platform_auth_log(200) WHERE action = 'login' AND actor_email = 'p3@userlog.proof.invalid' AND ip_address = '203.0.113.9';
  IF _n <> 1 THEN RAISE EXCEPTION 'PROOF FAILED [admin]: the sign-in was not listed once (%)', _n; END IF;
  SELECT count(*) INTO _n FROM public.platform_auth_log(200) WHERE action = 'token_refreshed';
  IF _n <> 0 THEN RAISE EXCEPTION 'PROOF FAILED [refresh]: a token refresh came back'; END IF;
  SELECT count(*) INTO _n FROM public.platform_auth_log(200, NULL, NULL, 'p3@userlog');
  IF _n <> 1 THEN RAISE EXCEPTION 'PROOF FAILED [search]: the search found % rows', _n; END IF;
  SELECT count(*) INTO _n FROM public.platform_auth_log(200, NULL, NULL, '%');
  IF _n <> 0 THEN RAISE EXCEPTION 'PROOF FAILED [wildcard]: a typed percent sign matched rows'; END IF;
  SELECT count(*) INTO _n FROM public.platform_auth_log(200, now() - interval '1 day');
  IF EXISTS (SELECT 1 FROM public.platform_auth_log(200, now() - interval '1 day') WHERE actor_email = 'p3@userlog.proof.invalid') THEN
    RAISE EXCEPTION 'PROOF FAILED [cursor]: the before-cursor did not cut newer rows';
  END IF;
  RESET ROLE;
  RAISE NOTICE 'ok: an admin reads sign-ins (not refreshes), search and cursor work';

  -- 4. exactly five plain columns: no token, no payload
  SELECT string_agg(n, ',' ORDER BY i) INTO _cols
    FROM pg_proc p, LATERAL unnest(p.proargnames, p.proargmodes) WITH ORDINALITY AS u(n, m, i)
   WHERE p.proname = 'platform_auth_log' AND m = 't';
  IF _cols <> 'logged_at,action,actor_email,user_id,ip_address' THEN
    RAISE EXCEPTION 'PROOF FAILED [columns]: %', _cols;
  END IF;
  PERFORM pg_temp.as_person(1);
  SET LOCAL ROLE authenticated;
  IF EXISTS (SELECT 1 FROM public.platform_auth_log(200) l WHERE l::text ILIKE '%SECRET-TOKEN-114%') THEN
    RAISE EXCEPTION 'PROOF FAILED [token]: a token came back in a row';
  END IF;
  RESET ROLE;
  RAISE NOTICE 'ok: five plain columns, and the token in the payload never comes back';

  -- 5. the trigger writes the history; nobody else can
  INSERT INTO public.user_roles (user_id, organization_id, role) VALUES
    ('f0000000-0000-4000-8000-000000114a02', '0a000000-0000-4000-8000-000000114a0a', 'owner'),
    ('f0000000-0000-4000-8000-000000114a03', '0a000000-0000-4000-8000-000000114a0a', 'tech');
  UPDATE public.user_roles SET role = 'dispatcher' WHERE user_id = 'f0000000-0000-4000-8000-000000114a03';
  UPDATE public.user_roles SET created_at = created_at WHERE user_id = 'f0000000-0000-4000-8000-000000114a03';
  DELETE FROM public.user_roles WHERE user_id = 'f0000000-0000-4000-8000-000000114a03';
  SELECT count(*) INTO _n FROM public.user_role_changes
   WHERE user_id = 'f0000000-0000-4000-8000-000000114a03'
     AND ((old_role IS NULL AND new_role = 'tech') OR (old_role = 'tech' AND new_role = 'dispatcher') OR (old_role = 'dispatcher' AND new_role IS NULL));
  IF _n <> 3 OR (SELECT count(*) FROM public.user_role_changes WHERE user_id = 'f0000000-0000-4000-8000-000000114a03') <> 3 THEN
    RAISE EXCEPTION 'PROOF FAILED [history]: expected add, change, remove and nothing for the untouched update';
  END IF;
  PERFORM pg_temp.as_person(2);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO _n FROM public.user_role_changes;
  IF _n <> 0 THEN RAISE EXCEPTION 'PROOF FAILED [history read]: a business owner read role changes'; END IF;
  _refused := false;
  BEGIN
    INSERT INTO public.user_role_changes (organization_id, user_id, new_role) VALUES ('0a000000-0000-4000-8000-000000114a0a', 'f0000000-0000-4000-8000-000000114a02', 'owner');
  EXCEPTION WHEN insufficient_privilege THEN _refused := true; END;
  RESET ROLE;
  IF NOT _refused THEN RAISE EXCEPTION 'PROOF FAILED [history write]: a business owner wrote a role change'; END IF;
  PERFORM pg_temp.as_person(1);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO _n FROM public.user_role_changes WHERE user_id = 'f0000000-0000-4000-8000-000000114a03';
  RESET ROLE;
  IF _n <> 3 THEN RAISE EXCEPTION 'PROOF FAILED [history admin]: the admin saw % rows', _n; END IF;
  RAISE NOTICE 'ok: the trigger wrote add, change and remove; only the admin reads them; nobody writes them';

  -- 6. mutation: take the admin check out and the fault must reproduce
  SELECT pg_get_functiondef('public.platform_auth_log(int, timestamptz, text[], text)'::regprocedure) INTO _def;
  IF position('NOT public.is_platform_admin(auth.uid())' IN _def) = 0 THEN
    RAISE EXCEPTION 'PROOF INCONCLUSIVE [mutation]: the admin check is not where the proof looks';
  END IF;
  EXECUTE replace(_def, 'auth.uid() IS NULL OR NOT public.is_platform_admin(auth.uid())', 'false');
  PERFORM pg_temp.as_person(2);
  SET LOCAL ROLE authenticated;
  _refused := false;
  BEGIN PERFORM * FROM public.platform_auth_log(); EXCEPTION WHEN insufficient_privilege THEN _refused := true; END;
  RESET ROLE;
  IF _refused THEN RAISE EXCEPTION 'PROOF INCONCLUSIVE [mutation]: without the check the owner was still refused'; END IF;
  RAISE NOTICE 'ok: without the admin check a business owner reads the log, so the check is what refuses';

  RAISE NOTICE 'ALL USER LOG PROOFS PASSED';
END $proof$;

ROLLBACK;
