-- ROLLBACK for 20261130130000_owner-invites-come-from-an-owner.sql.
--
-- WHAT THIS UNDOES: drops the two restrictive policies. org_invites_manage
-- then decides on its own again, for every role.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/rollback/20261130130000_owner-invites-come-from-an-owner.down.sql

DROP POLICY IF EXISTS "an owner invite is added by an owner" ON public.org_invites;
DROP POLICY IF EXISTS "an owner invite is changed by an owner" ON public.org_invites;
