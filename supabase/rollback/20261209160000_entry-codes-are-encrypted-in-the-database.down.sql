-- Undo 20261209160000_entry-codes-are-encrypted-in-the-database: put the five
-- columns back to plain text, restore the readers and the two length limits.
-- Needs the Vault secret property_entry_code_key to still be there; without it
-- this stops and changes nothing. The key is left in Vault, so an older backup
-- still opens. The app works with or without this having run.
--
-- Not a migration: run it by hand, only with approval.

BEGIN;

LOCK TABLE public.properties IN SHARE ROW EXCLUSIVE MODE;
DROP TRIGGER IF EXISTS properties_seal_entry_codes ON public.properties;

UPDATE public.properties p
   SET
       gate_code = entry_codes.open(p.gate_code, p.id, 'gate_code'),
       lock_box_code = entry_codes.open(p.lock_box_code, p.id, 'lock_box_code'),
       key_location = entry_codes.open(p.key_location, p.id, 'key_location'),
       key_tag = entry_codes.open(p.key_tag, p.id, 'key_tag'),
       alarm_notes = entry_codes.open(p.alarm_notes, p.id, 'alarm_notes')
 WHERE left(p.gate_code, 5) = 'enc1:'
    OR left(p.lock_box_code, 5) = 'enc1:'
    OR left(p.key_location, 5) = 'enc1:'
    OR left(p.key_tag, 5) = 'enc1:'
    OR left(p.alarm_notes, 5) = 'enc1:';

ALTER TABLE public.properties DROP CONSTRAINT IF EXISTS properties_key_tag_length;
ALTER TABLE public.properties ADD CONSTRAINT properties_key_tag_length
  CHECK (key_tag IS NULL OR char_length(key_tag) <= 40);
ALTER TABLE public.properties DROP CONSTRAINT IF EXISTS properties_alarm_notes_length;
ALTER TABLE public.properties ADD CONSTRAINT properties_alarm_notes_length
  CHECK (alarm_notes IS NULL OR char_length(alarm_notes) <= 500);

CREATE OR REPLACE FUNCTION public.property_access_codes(_property_ids uuid[])
RETURNS TABLE (property_id uuid, gate_code text, lock_box_code text, key_location text, key_tag text, alarm_notes text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT p.id, p.gate_code, p.lock_box_code, p.key_location, p.key_tag, p.alarm_notes
    FROM public.properties p
    JOIN public.organizations o ON o.id = p.organization_id
   WHERE p.id = ANY (COALESCE(_property_ids, '{}'::uuid[]))
     AND (
       (
         public.has_permission((SELECT auth.uid()), p.organization_id, 'view_client_directory')
         -- The floor (#863): a technician reads a code on their day only.
         AND NOT public.has_role((SELECT auth.uid()), p.organization_id, 'tech'::public.app_role)
       )
       OR EXISTS (
         SELECT 1
           FROM public.visits v
           JOIN public.staff s ON s.id = v.assigned_staff_id
          WHERE v.property_id = p.id
            AND v.organization_id = p.organization_id
            AND s.user_id = (SELECT auth.uid())
            AND s.organization_id = p.organization_id
            AND s.active
            AND v.status IN ('scheduled', 'in_progress')
            AND v.scheduled_on = (now() AT TIME ZONE COALESCE(o.timezone, 'America/Chicago'))::date
            -- A stay visit opens the codes only through stay_access_codes.
            AND NOT EXISTS (SELECT 1 FROM public.subscriptions sub
                             WHERE sub.id = v.subscription_id AND sub.stay_id IS NOT NULL)
       )
     );
$function$;

CREATE OR REPLACE FUNCTION public.stay_access_codes(_stay_ids uuid[])
RETURNS TABLE (
  stay_id uuid,
  property_id uuid,
  gate_code text,
  lock_box_code text,
  key_location text,
  key_tag text,
  alarm_notes text
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  _uid uuid := auth.uid();
  _row record;
  _staff_name text;
BEGIN
  IF _uid IS NULL THEN RETURN; END IF;
  FOR _row IN
    SELECT st.id AS stay_id, st.organization_id, st.client_id, p.id AS property_id,
           p.gate_code, p.lock_box_code, p.key_location, p.key_tag, p.alarm_notes,
           (public.has_permission(_uid, st.organization_id, 'view_client_directory')
            AND NOT public.has_role(_uid, st.organization_id, 'tech'::public.app_role)) AS office
      FROM (SELECT DISTINCT a.id FROM unnest(COALESCE(_stay_ids, '{}'::uuid[])) AS a(id)) asked
      JOIN public.stays st ON st.id = asked.id
      JOIN public.properties p ON p.id = st.property_id
      JOIN public.organizations o ON o.id = st.organization_id
      CROSS JOIN LATERAL (
        SELECT (now() AT TIME ZONE COALESCE(o.timezone, 'America/Chicago'))::date AS today
      ) t
      CROSS JOIN LATERAL (
        SELECT min(v.scheduled_on) AS first_day, max(v.scheduled_on) AS last_day
          FROM public.visits v JOIN public.subscriptions s ON s.id = v.subscription_id
         WHERE s.stay_id = st.id AND v.status <> 'canceled'
      ) w
     WHERE st.status <> 'canceled'
       AND (
         (
           public.has_permission(_uid, st.organization_id, 'view_client_directory')
           -- The floor (#863): a technician reads a code on their days only.
           AND NOT public.has_role(_uid, st.organization_id, 'tech'::public.app_role)
         )
         -- The stay's sitter: the whole window.
         OR EXISTS (
           SELECT 1
             FROM public.staff sf
             JOIN public.visits v ON v.assigned_staff_id = sf.id
             JOIN public.subscriptions s ON s.id = v.subscription_id
            WHERE sf.id = st.assigned_staff_id
              AND sf.user_id = _uid
              AND sf.organization_id = st.organization_id
              AND sf.active
              AND s.stay_id = st.id
              AND v.status <> 'canceled'
              AND t.today BETWEEN w.first_day - 1 AND w.last_day
         )
         -- Anyone covering a visit: that visit's day.
         OR EXISTS (
           SELECT 1
             FROM public.staff sf
             JOIN public.visits v ON v.assigned_staff_id = sf.id
             JOIN public.subscriptions s ON s.id = v.subscription_id
            WHERE sf.user_id = _uid
              AND sf.organization_id = st.organization_id
              AND sf.active
              AND s.stay_id = st.id
              AND v.status IN ('scheduled', 'in_progress')
              AND v.scheduled_on = t.today
         )
       )
     LIMIT 200
  LOOP
    SELECT display_name INTO _staff_name FROM public.staff
     WHERE user_id = _uid AND organization_id = _row.organization_id LIMIT 1;
    INSERT INTO public.activity_log (organization_id, client_id, property_id, actor_user_id, actor_label, kind, summary, meta)
    VALUES (_row.organization_id, _row.client_id, _row.property_id, _uid, _staff_name, 'stay.access_viewed',
            'Viewed the access codes for a stay',
            jsonb_build_object('stay_id', _row.stay_id, 'as', CASE WHEN _row.office THEN 'office' ELSE 'sitter' END));
    stay_id := _row.stay_id;
    property_id := _row.property_id;
    gate_code := _row.gate_code;
    lock_box_code := _row.lock_box_code;
    key_location := _row.key_location;
    key_tag := _row.key_tag;
    alarm_notes := _row.alarm_notes;
    RETURN NEXT;
  END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION public.calendar_feed_events(_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _feed public.calendar_feeds%ROWTYPE;
  _org public.organizations%ROWTYPE;
  _tz text;
  _today date;
  _codes boolean;
  _events jsonb;
  _holder text;
BEGIN
  IF _token_hash IS NULL OR _token_hash !~ '^[0-9a-f]{64}$' THEN RETURN NULL; END IF;

  SELECT * INTO _feed FROM public.calendar_feeds WHERE token_hash = _token_hash;
  IF NOT FOUND THEN RETURN NULL; END IF;

  -- Still a member of the organization the link was minted in.
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles
     WHERE user_id = _feed.user_id AND organization_id = _feed.organization_id
  ) THEN
    RETURN NULL;
  END IF;
  -- Still entitled to this scope. has_permission answers for the named user
  -- when no one is signed in, which is the service role calling here.
  IF _feed.scope = 'org'
     AND NOT public.has_permission(_feed.user_id, _feed.organization_id, 'view_client_directory') THEN
    RETURN NULL;
  END IF;
  IF _feed.scope = 'mine' AND NOT EXISTS (
    SELECT 1 FROM public.staff
     WHERE user_id = _feed.user_id AND organization_id = _feed.organization_id AND active = true
  ) THEN
    RETURN NULL;
  END IF;

  SELECT * INTO _org FROM public.organizations WHERE id = _feed.organization_id;
  _tz := COALESCE(NULLIF(_org.timezone, ''), 'America/Chicago');
  _today := (now() AT TIME ZONE _tz)::date;
  -- Access codes: the owner's switch, and never on the org-wide feed.
  _codes := _feed.scope = 'mine' AND COALESCE(_org.calendar_feed_access_codes, false);

  SELECT s.display_name INTO _holder FROM public.staff s
   WHERE s.user_id = _feed.user_id AND s.organization_id = _feed.organization_id
   ORDER BY s.active DESC, s.created_at LIMIT 1;

  SELECT COALESCE(jsonb_agg(e ORDER BY e->>'scheduled_on', e->>'eta_start', e->>'id'), '[]'::jsonb)
    INTO _events
    FROM (
      SELECT jsonb_build_object(
               'id', v.id,
               'scheduled_on', v.scheduled_on,
               'status', v.status,
               'eta_start', v.eta_start,
               'eta_end', v.eta_end,
               'updated_at', v.updated_at,
               'client_name', c.display_name,
               'street', p.street,
               'city', p.city,
               'region', p.region,
               'postal_code', p.postal_code,
               'tech_name', st.display_name,
               'gate_code', CASE WHEN _codes THEN p.gate_code END,
               'lock_box_code', CASE WHEN _codes THEN p.lock_box_code END,
               'key_location', CASE WHEN _codes THEN p.key_location END
             ) AS e
        FROM public.visits v
        JOIN public.clients c
          ON c.id = v.client_id AND c.organization_id = _feed.organization_id
        JOIN public.properties p
          ON p.id = v.property_id AND p.organization_id = _feed.organization_id
        LEFT JOIN public.staff st
          ON st.id = v.assigned_staff_id AND st.organization_id = _feed.organization_id
       WHERE v.organization_id = _feed.organization_id
         AND v.scheduled_on BETWEEN _today - 7 AND _today + 60
         AND (
           _feed.scope = 'org'
           OR v.assigned_staff_id IN (
             SELECT id FROM public.staff
              WHERE user_id = _feed.user_id AND organization_id = _feed.organization_id
           )
         )
       LIMIT 5000
    ) q;

  -- A calendar app polls every few minutes to every few hours. Recording
  -- each poll would be a write per poll per subscriber; recording it at most
  -- every quarter hour still answers "is my calendar actually reading this".
  UPDATE public.calendar_feeds SET last_fetched_at = now()
   WHERE id = _feed.id
     AND (last_fetched_at IS NULL OR last_fetched_at < now() - interval '15 minutes');

  RETURN jsonb_build_object(
    'scope', _feed.scope,
    'org_name', _org.name,
    'timezone', _tz,
    'holder_name', _holder,
    'from', _today - 7,
    'through', _today + 60,
    'events', _events
  );
END $function$;

DROP FUNCTION IF EXISTS public.property_codes_for_server(uuid[]);
DROP SCHEMA IF EXISTS entry_codes CASCADE;

COMMIT;
