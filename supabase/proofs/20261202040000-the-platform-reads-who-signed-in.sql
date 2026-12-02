-- Proof for 20261202040000: only a platform admin reads the sign-in log.
-- One copy of the proof, in tests/sql/. Ends in ROLLBACK.
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/proofs/20261202040000-the-platform-reads-who-signed-in.sql

\ir ../../tests/sql/the-platform-reads-who-signed-in.proof.sql
