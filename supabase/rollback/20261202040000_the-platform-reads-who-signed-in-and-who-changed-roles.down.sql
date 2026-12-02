-- ROLLBACK for 20261202040000_the-platform-reads-who-signed-in-and-who-changed-roles.sql.
--
-- WHAT THIS UNDOES: the sign-in log function goes away, and the role-change
-- history table with the rows it collected is DROPPED (take a copy first if
-- the history matters: see MIGRATION-STEP.md). Roles themselves are untouched.
-- The owner-keeping trigger is not touched.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/rollback/20261202040000_the-platform-reads-who-signed-in-and-who-changed-roles.down.sql

DROP TRIGGER IF EXISTS user_roles_history_on_insert ON public.user_roles;
DROP TRIGGER IF EXISTS user_roles_history_on_role_change ON public.user_roles;
DROP TRIGGER IF EXISTS user_roles_history_on_delete ON public.user_roles;
DROP FUNCTION IF EXISTS public.tg_user_roles_keep_history();
DROP TABLE IF EXISTS public.user_role_changes;
DROP FUNCTION IF EXISTS public.platform_auth_log(int, timestamptz, text[], text);
