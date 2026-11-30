-- Invites are read signed-in or by the server.
--
-- PROPOSED MIGRATION. File only: not applied to any live database by the
-- change that adds it.
--
-- org_invites still carries Supabase's default table grants to anon. No
-- signed-out screen uses them: /auth and Get started ask checkEmailAccount,
-- and the invitation link asks lookupInviteByToken, both server functions on
-- the service role. Every other read and write is a signed-in person's, or
-- the server's. authenticated and service_role are untouched.

REVOKE ALL PRIVILEGES ON TABLE public.org_invites FROM anon;

-- A policy for anon alone has nothing left to apply to. The repository
-- defines none; this also covers one added outside it. A policy that names
-- another role too is left alone.
DO $anon_policies$
DECLARE _p record;
BEGIN
  FOR _p IN
    SELECT policyname FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'org_invites'
       AND roles = ARRAY['anon']::name[]
  LOOP
    RAISE NOTICE 'dropping policy "%" on public.org_invites', _p.policyname;
    EXECUTE format('DROP POLICY %I ON public.org_invites', _p.policyname);
  END LOOP;
END
$anon_policies$;

-- Asked as "can anon", so a grant to PUBLIC or on one column counts too.
DO $verify$
DECLARE _priv text;
BEGIN
  FOREACH _priv IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] LOOP
    IF has_table_privilege('anon', 'public.org_invites', _priv) THEN
      RAISE EXCEPTION 'anon still holds % on public.org_invites', _priv;
    END IF;
  END LOOP;
  IF has_any_column_privilege('anon', 'public.org_invites', 'SELECT, INSERT, UPDATE, REFERENCES') THEN
    RAISE EXCEPTION 'anon still holds a column privilege on public.org_invites';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies
              WHERE schemaname = 'public' AND tablename = 'org_invites'
                AND roles = ARRAY['anon']::name[]) THEN
    RAISE EXCEPTION 'public.org_invites still has a policy for anon alone';
  END IF;
  IF NOT has_table_privilege('authenticated', 'public.org_invites', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.org_invites', 'SELECT') THEN
    RAISE EXCEPTION 'a signed-in or server role lost its read of public.org_invites';
  END IF;
END
$verify$;
