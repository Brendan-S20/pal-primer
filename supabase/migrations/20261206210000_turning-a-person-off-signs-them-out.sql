-- Turning a person off signs them out (#1219).
--
-- 20261009180000 made "off" take their access away at once, but their devices
-- stayed signed in and kept their push registrations. /security says access
-- ends immediately, mobile included.
--
-- A trigger on staff, not a step in set_staff_active: the staff UPDATE policy
-- lets an owner write staff.active straight from the browser.
--
-- Deleting auth.sessions takes the refresh tokens with it. A token already
-- issued lasts until it expires, and reaches nothing meanwhile (off means off).
-- They can sign in again, and are told their access is off (/access-off).
--
-- Somebody still on with another business stays signed in, and loses only the
-- push registrations they made for this one.
--
-- People turned off before this file are not signed out by it.
--
-- Replays into an empty database: staff, push_subscriptions and auth.sessions
-- all exist before it, and nothing below needs a row.

CREATE OR REPLACE FUNCTION public.tg_sign_out_a_turned_off_person()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.user_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM public.staff WHERE user_id = NEW.user_id AND active) THEN
    DELETE FROM public.push_subscriptions
     WHERE user_id = NEW.user_id AND organization_id = NEW.organization_id;
  ELSE
    DELETE FROM public.push_subscriptions WHERE user_id = NEW.user_id;
    DELETE FROM auth.sessions WHERE user_id = NEW.user_id;
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.tg_sign_out_a_turned_off_person() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tg_sign_out_a_turned_off_person ON public.staff;
CREATE TRIGGER tg_sign_out_a_turned_off_person
  AFTER UPDATE OF active ON public.staff
  FOR EACH ROW
  WHEN (OLD.active AND NOT NEW.active)
  EXECUTE FUNCTION public.tg_sign_out_a_turned_off_person();

-- Fail here, not later: without this privilege every "turn off" would error.
DO $check$
BEGIN
  IF NOT has_table_privilege(
    (SELECT proowner FROM pg_proc
      WHERE oid = 'public.tg_sign_out_a_turned_off_person()'::regprocedure),
    'auth.sessions', 'DELETE'
  ) THEN
    RAISE EXCEPTION 'the owner of tg_sign_out_a_turned_off_person cannot delete auth.sessions';
  END IF;
END;
$check$;
