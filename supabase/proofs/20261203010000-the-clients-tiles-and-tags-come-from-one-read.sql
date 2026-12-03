-- Proof for 20261203010000: the clients tiles and tags come from one read.
-- One copy of the proof, in tests/sql/. Ends in ROLLBACK.
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/proofs/20261203010000-the-clients-tiles-and-tags-come-from-one-read.sql

\ir ../../tests/sql/the-clients-tiles-and-tags-come-from-one-read.proof.sql
