-- The platform reads who signed up, signed in and changed roles.
--
-- PROPOSED MIGRATION. File only: not applied to any live database by the
-- change that adds it. Goes after 20261130150000.
--
-- Platform Admin has no single place that lists sign-ups, sign-ins, invites
-- or role changes (#1129, section B). Two sources were not readable by the app:
--
--   1. auth.audit_log_entries holds sign-up, sign-in, recovery, invite and
--      user-deleted events, but the app's roles cannot read the auth schema.
--      platform_auth_log() is a definer function that platform admins alone
--      may call. It returns five columns (time, action, email, user id, IP),
--      never the raw payload, never a token. Token refreshes and revokes are
--      left out: they are noise, one every hour per open tab.
--   2. Nothing kept a history of role changes. user_role_changes records each
--      one, written only by a trigger on user_roles. No policy lets anyone
--      insert, update or delete a row; platform admins may read them.
--
-- user_roles_keeps_an_active_owner (BEFORE UPDATE) is not touched. The new
-- triggers run AFTER the write, so a change that trigger refuses leaves no row.
-- The history has no foreign keys on purpose: a removed user or business must
-- not erase the record that a role was held.
--
-- Failed sign-ins are not in auth.audit_log_entries and are not part of this.

-- ── 1. Who may read the auth log ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.platform_auth_log(
  _limit int DEFAULT 50,
  _before timestamptz DEFAULT NULL,
  _actions text[] DEFAULT NULL,
  _search text DEFAULT NULL
)
RETURNS TABLE (
  logged_at timestamptz,
  action text,
  actor_email text,
  user_id uuid,
  ip_address text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  _n int := LEAST(GREATEST(COALESCE(_limit, 50), 1), 200);
  _q text := NULLIF(btrim(COALESCE(_search, '')), '');
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_platform_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  IF _q IS NOT NULL THEN
    -- The search is a plain substring: no wildcard the caller typed counts.
    _q := '%' || replace(replace(replace(lower(_q), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  END IF;

  RETURN QUERY
  SELECT
    e.created_at,
    (e.payload ->> 'action')::text,
    COALESCE(e.payload -> 'traits' ->> 'user_email', e.payload ->> 'actor_username')::text,
    CASE
      WHEN COALESCE(e.payload -> 'traits' ->> 'user_id', e.payload ->> 'actor_id')
           ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN COALESCE(e.payload -> 'traits' ->> 'user_id', e.payload ->> 'actor_id')::uuid
    END,
    NULLIF(e.ip_address, '')::text
  FROM auth.audit_log_entries e
  WHERE (e.payload ->> 'action') IS NOT NULL
    AND (e.payload ->> 'action') NOT IN ('token_refreshed', 'token_revoked')
    AND (_before IS NULL OR e.created_at < _before)
    AND (_actions IS NULL OR (e.payload ->> 'action') = ANY (_actions))
    AND (
      _q IS NULL
      OR lower(COALESCE(e.payload -> 'traits' ->> 'user_email', e.payload ->> 'actor_username', '')) LIKE _q
    )
  ORDER BY e.created_at DESC
  LIMIT _n;
END
$fn$;

REVOKE ALL ON FUNCTION public.platform_auth_log(int, timestamptz, text[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.platform_auth_log(int, timestamptz, text[], text) TO authenticated;

COMMENT ON FUNCTION public.platform_auth_log(int, timestamptz, text[], text) IS
  'Platform admins only (checked inside). Reads auth.audit_log_entries, newest first, without token refreshes. Returns time, action, email, user id, IP; never the payload (20261202040000).';

-- ── 2. Role-change history ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.user_role_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  user_id uuid NOT NULL,
  old_role public.app_role,
  new_role public.app_role,
  changed_by uuid,
  changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS user_role_changes_changed_at_idx
  ON public.user_role_changes (changed_at DESC);

ALTER TABLE public.user_role_changes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.user_role_changes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.user_role_changes TO authenticated;

DROP POLICY IF EXISTS "platform admins read role changes" ON public.user_role_changes;
CREATE POLICY "platform admins read role changes" ON public.user_role_changes
  FOR SELECT TO authenticated
  USING (public.is_platform_admin((SELECT auth.uid())));
-- No INSERT, UPDATE or DELETE policy, for anyone: rows come from the trigger.
-- The two-step rule every table with row security carries (20261002010000).
SELECT public.require_mfa_policy('public.user_role_changes');

CREATE OR REPLACE FUNCTION public.tg_user_roles_keep_history()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.user_role_changes (organization_id, user_id, old_role, new_role, changed_by)
    VALUES (NEW.organization_id, NEW.user_id, NULL, NEW.role, auth.uid());
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    INSERT INTO public.user_role_changes (organization_id, user_id, old_role, new_role, changed_by)
    VALUES (NEW.organization_id, NEW.user_id, OLD.role, NEW.role, auth.uid());
    RETURN NEW;
  ELSE
    INSERT INTO public.user_role_changes (organization_id, user_id, old_role, new_role, changed_by)
    VALUES (OLD.organization_id, OLD.user_id, OLD.role, NULL, auth.uid());
    RETURN OLD;
  END IF;
END
$fn$;

REVOKE ALL ON FUNCTION public.tg_user_roles_keep_history() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS user_roles_history_on_insert ON public.user_roles;
CREATE TRIGGER user_roles_history_on_insert
  AFTER INSERT ON public.user_roles
  FOR EACH ROW EXECUTE FUNCTION public.tg_user_roles_keep_history();

DROP TRIGGER IF EXISTS user_roles_history_on_role_change ON public.user_roles;
CREATE TRIGGER user_roles_history_on_role_change
  AFTER UPDATE OF role ON public.user_roles
  FOR EACH ROW
  WHEN (OLD.role IS DISTINCT FROM NEW.role)
  EXECUTE FUNCTION public.tg_user_roles_keep_history();

DROP TRIGGER IF EXISTS user_roles_history_on_delete ON public.user_roles;
CREATE TRIGGER user_roles_history_on_delete
  AFTER DELETE ON public.user_roles
  FOR EACH ROW EXECUTE FUNCTION public.tg_user_roles_keep_history();

DO $verify$
BEGIN
  IF has_function_privilege('anon', 'public.platform_auth_log(int, timestamptz, text[], text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'platform_auth_log is callable by anon';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.platform_auth_log(int, timestamptz, text[], text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'platform_auth_log is not callable by authenticated';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.user_role_changes'::regclass) THEN
    RAISE EXCEPTION 'user_role_changes has no row security';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies
              WHERE schemaname = 'public' AND tablename = 'user_role_changes'
                AND permissive = 'PERMISSIVE' AND cmd <> 'SELECT') THEN
    RAISE EXCEPTION 'user_role_changes has a policy that lets someone write';
  END IF;
  IF (SELECT count(*) FROM pg_trigger
       WHERE tgrelid = 'public.user_roles'::regclass AND NOT tgisinternal
         AND tgname LIKE 'user_roles_history_on_%') <> 3 THEN
    RAISE EXCEPTION 'the role-history triggers are not all attached';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger
                  WHERE tgrelid = 'public.user_roles'::regclass
                    AND tgname = 'user_roles_keeps_an_active_owner') THEN
    RAISE EXCEPTION 'the owner-keeping trigger is missing';
  END IF;
END
$verify$;
