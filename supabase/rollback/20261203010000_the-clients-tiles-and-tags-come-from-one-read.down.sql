-- ROLLBACK for 20261203010000_the-clients-tiles-and-tags-come-from-one-read.sql.
--
-- WHAT THIS UNDOES: the clients_summary function goes away. It holds no data
-- and nothing else reads it but the /clients page, which falls back to the
-- table reads it used before (loadClientsSummary).
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/rollback/20261203010000_the-clients-tiles-and-tags-come-from-one-read.down.sql

DROP FUNCTION IF EXISTS public.clients_summary(uuid, date, integer);
