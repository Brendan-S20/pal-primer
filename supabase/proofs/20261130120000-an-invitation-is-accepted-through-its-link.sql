-- Proof for 20261130120000: an invitation is accepted through its link.
-- One copy of the proof, in tests/sql/. Ends in ROLLBACK.
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/proofs/20261130120000-an-invitation-is-accepted-through-its-link.sql

\ir ../../tests/sql/an-invitation-is-accepted-through-its-link.proof.sql
