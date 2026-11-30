-- Proof for 20261128120000 (#1030): the starting pet-waste service keeps being
-- the default price after it is renamed. One copy for both runners: CI's
-- database job executes this wrapper after replaying all migrations; the local
-- Vitest runner runs the shared file directly. It ends in ROLLBACK.
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/proofs/20261128120000-a-renamed-starting-service-stays-the-default.sql

\ir ../../tests/sql/a-renamed-starting-service-stays-the-default.proof.sql
