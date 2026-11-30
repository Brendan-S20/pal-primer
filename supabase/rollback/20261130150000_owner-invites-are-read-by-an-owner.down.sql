-- ROLLBACK for 20261130150000_owner-invites-are-read-by-an-owner.sql.
--
-- WHAT THIS UNDOES: anyone org_invites_manage allows (owner or office
-- manager) reads owner invites again, their tokens included.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/rollback/20261130150000_owner-invites-are-read-by-an-owner.down.sql

DROP POLICY IF EXISTS "an owner invite is read by an owner" ON public.org_invites;
