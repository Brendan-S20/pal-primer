-- Rollback for 20261128120000. The app tolerates the column being absent.
-- Names an owner has changed are kept; only the flag is removed.
DO $splice$
DECLARE
  _def text;
BEGIN
  _def := pg_get_functiondef('public.public_quote(text, text, integer, text, text, uuid)'::regprocedure);
  EXECUTE replace(_def, 'ORDER BY s.is_starter DESC, ', 'ORDER BY ');
END
$splice$;

DROP TRIGGER IF EXISTS services_starter_flag ON public.services;
DROP FUNCTION IF EXISTS public.tg_services_starter_flag();
DROP INDEX IF EXISTS public.services_one_starter_per_org;
ALTER TABLE public.services DROP COLUMN IF EXISTS is_starter;
