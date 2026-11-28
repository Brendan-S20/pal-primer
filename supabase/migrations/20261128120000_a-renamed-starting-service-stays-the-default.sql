-- A renamed starting service stays the default (#1030).
--
-- PROPOSED MIGRATION. File only: not applied to any live database by the
-- change that adds it. Brendan signs off before it reaches production.
--
-- The pet-waste service a plan, a quote and the public signup are priced from
-- when no service is named was found by its NAME, "Pet waste removal"
-- (defaultPetWasteService, public_quote). Renaming it while a second
-- pet-waste service exists silently moved that default to whichever name
-- sorts first, so setup could not offer to name it.
--
-- services.is_starter is the stable key. The database sets it; the API cannot.
-- Both pickers read it first and keep their old order after it, so a business
-- with no flagged row is priced exactly as before. Setup offers the naming
-- field only for a flagged row, so the app is safe before this file runs.

ALTER TABLE public.services
  ADD COLUMN IF NOT EXISTS is_starter boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.services.is_starter IS
  'The business''s starting pet-waste service (the seeded one), whatever it is now named. Set by the database; an API caller cannot change it. #1030';

CREATE UNIQUE INDEX IF NOT EXISTS services_one_starter_per_org
  ON public.services (organization_id) WHERE is_starter;

-- Today's default keeps its place: the row the seed's name still finds. A
-- service already renamed is left unflagged and is picked as it was before.
--
-- services_touch_updated_at is held off for this one write: an untouched
-- starter is recognized by updated_at = created_at (20261112050000), and
-- flagging a row is not an owner editing it. One DO block, so the trigger is
-- never left off by a failed backfill.
DO $starter_backfill$
BEGIN
  ALTER TABLE public.services DISABLE TRIGGER services_touch_updated_at;
  UPDATE public.services s
     SET is_starter = true
   WHERE s.service_line = 'pet_waste'
     AND s.name = 'Pet waste removal'
     AND NOT s.is_starter
     AND NOT EXISTS (SELECT 1 FROM public.services o
                      WHERE o.organization_id = s.organization_id AND o.is_starter);
  ALTER TABLE public.services ENABLE TRIGGER services_touch_updated_at;
END
$starter_backfill$;

-- SECURITY INVOKER on purpose: current_user is then the caller's role.
CREATE OR REPLACE FUNCTION public.tg_services_starter_flag()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user IN ('anon', 'authenticated') THEN
      NEW.is_starter := false;
    END IF;
    IF NEW.name = 'Pet waste removal'
       AND NOT EXISTS (SELECT 1 FROM public.services s
                        WHERE s.organization_id = NEW.organization_id AND s.is_starter) THEN
      NEW.is_starter := true;
    END IF;
  ELSIF current_user IN ('anon', 'authenticated') THEN
    NEW.is_starter := OLD.is_starter;
  END IF;
  IF NEW.service_line <> 'pet_waste' THEN
    NEW.is_starter := false;
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.tg_services_starter_flag() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS services_starter_flag ON public.services;
CREATE TRIGGER services_starter_flag
  BEFORE INSERT OR UPDATE ON public.services
  FOR EACH ROW EXECUTE FUNCTION public.tg_services_starter_flag();

-- public_quote picks the default as defaultPetWasteService does: the flagged
-- row first. Spliced, as 20261112061000 did, so every earlier splice stands.
DO $splice$
DECLARE
  _def text;
  _from CONSTANT text := 'ORDER BY (s.name = ''Pet waste removal'') DESC, lower(s.name), s.id';
  _to CONSTANT text := 'ORDER BY s.is_starter DESC, (s.name = ''Pet waste removal'') DESC, lower(s.name), s.id';
  _n integer;
BEGIN
  _def := pg_get_functiondef('public.public_quote(text, text, integer, text, text, uuid)'::regprocedure);
  IF strpos(_def, 's.is_starter DESC') > 0 THEN
    RAISE NOTICE 'public_quote already picks the starting service; leaving it alone.';
    RETURN;
  END IF;
  _n := (length(_def) - length(replace(_def, _from, ''))) / length(_from);
  IF _n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'public_quote contains the default-service order % time(s), not once; the splice anchor moved.', _n;
  END IF;
  EXECUTE replace(_def, _from, _to);
END
$splice$;

DO $verify$
BEGIN
  IF strpos(pg_get_functiondef('public.public_quote(text, text, integer, text, text, uuid)'::regprocedure),
            's.is_starter DESC') = 0 THEN
    RAISE EXCEPTION 'public_quote does not pick the starting service (#1030)';
  END IF;
  IF NOT has_function_privilege('anon', 'public.public_quote(text, text, integer, text, text, uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'the public signup lost public_quote';
  END IF;
  IF (SELECT count(*) FROM pg_trigger
       WHERE tgrelid = 'public.services'::regclass
         AND tgname IN ('services_starter_flag', 'services_touch_updated_at')
         AND tgenabled <> 'D') <> 2 THEN
    RAISE EXCEPTION 'a services trigger is missing or disabled';
  END IF;
END
$verify$;
