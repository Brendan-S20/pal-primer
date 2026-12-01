-- ROLLBACK for 20261130140000_invites-are-read-signed-in-or-by-the-server.sql.
--
-- WHAT THIS UNDOES: gives anon back SELECT, INSERT, UPDATE and DELETE on
-- public.org_invites, what it held after 20261110130000. Row-level security
-- still applies to it.
--
-- WHAT THIS DOES **NOT** UNDO: TRUNCATE, REFERENCES and TRIGGER stay revoked
-- (20261110130000). A policy for anon alone, if one existed, is not
-- recreated: the repository defines none, and the migration prints the name
-- of any it drops.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/rollback/20261130140000_invites-are-read-signed-in-or-by-the-server.down.sql

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.org_invites TO anon;
