-- Undo 20261209190000_a-new-business-is-finished-in-one-database-call: drop the
-- one-call signup function. Nothing it wrote is touched. The app works with or
-- without it (it falls back to the step-by-step path on PGRST202 / 42883).
--
-- Not a migration: run it by hand, only with approval.

BEGIN;
DROP FUNCTION IF EXISTS public.bootstrap_organization_and_finish(text, text, text, jsonb, text, text, text);
COMMIT;
