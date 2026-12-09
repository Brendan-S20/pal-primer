-- Gate code, lock box code, key location, key tag and alarm details are
-- encrypted in the database (#1221). Until now they were plain text, covered
-- only by disk encryption.
--
-- DO NOT APPLY until the app build that reads through
-- property_codes_for_server is live (docs/a-grant-that-narrows-ships-after-
-- the-app.md has the same order). Right after applying, copy the Vault secret
-- `property_entry_code_key` into the password manager: our backups do not
-- include Vault, so a restore into a new project cannot read the codes
-- without it. Undo: supabase/rollback/20261209160000_entry-codes-are-encrypted-in-the-database.down.sql.
--
-- The key is 256 random bits made here, straight into Supabase Vault. It is in
-- no file, no environment variable and no app bundle. A stored value is
--   enc1:<base64 OpenPGP AES-256 message>
-- whose plaintext starts with the property id and column name, so a ciphertext
-- copied to another row or column does not open there.
--
-- Writers do not change: a trigger seals whatever is written. Readers are the
-- three functions that already carried the access rules, plus one for the
-- app's server. The database can decrypt, so this protects the table, dumps
-- and backups, not someone running SQL as the database owner.
--
-- A new database function that needs one of these five values must call
-- entry_codes.open. Idempotent.

BEGIN;

CREATE SCHEMA IF NOT EXISTS entry_codes;
REVOKE ALL ON SCHEMA entry_codes FROM PUBLIC, anon, authenticated, service_role;

DO $key$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'property_entry_code_key') THEN
    PERFORM vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'base64'),
      'property_entry_code_key',
      'Encrypts the entry codes on public.properties (#1221). Losing it loses the codes.');
  END IF;
END;
$key$;

CREATE OR REPLACE FUNCTION entry_codes.key()
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_temp'
AS $function$
DECLARE
  _key text;
BEGIN
  SELECT decrypted_secret INTO _key
    FROM vault.decrypted_secrets WHERE name = 'property_entry_code_key';
  -- Never carry on without it: a write would otherwise store plain text.
  IF COALESCE(_key, '') = '' THEN
    RAISE EXCEPTION 'the entry code key is missing from Vault';
  END IF;
  RETURN _key;
END;
$function$;

CREATE OR REPLACE FUNCTION entry_codes.seal(_value text, _property_id uuid, _column text)
RETURNS text
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path TO 'pg_temp'
AS $function$
  SELECT CASE
    -- Nothing to hide, and "is a code set" keeps working.
    WHEN _value IS NULL OR _value = '' THEN _value
    ELSE 'enc1:' || translate(encode(extensions.pgp_sym_encrypt(
           _property_id::text || '/' || _column || '/' || _value,
           entry_codes.key(),
           -- The key is already 256 random bits, so no password stretching.
           'cipher-algo=aes256, s2k-mode=1, compress-algo=0, unicode-mode=1'), 'base64'), E'\n', '')
  END;
$function$;

-- The plain value. A value without the prefix is returned as it is. A prefixed
-- value that is not this row's and column's raises, so a reader shows "not
-- loaded" rather than a blank an editor could save over.
CREATE OR REPLACE FUNCTION entry_codes.open(_stored text, _property_id uuid, _column text)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_temp'
AS $function$
DECLARE
  _plain text;
  _bound text;
BEGIN
  IF _stored IS NULL OR left(_stored, 5) <> 'enc1:' THEN
    RETURN _stored;
  END IF;
  _plain := extensions.pgp_sym_decrypt(
    decode(substr(_stored, 6), 'base64'), entry_codes.key(), 'unicode-mode=1');
  _bound := _property_id::text || '/' || _column || '/';
  IF left(_plain, length(_bound)) <> _bound THEN
    RAISE EXCEPTION 'this entry code belongs to another property or field';
  END IF;
  RETURN substr(_plain, length(_bound) + 1);
END;
$function$;

-- Whether a value is already the sealed form for this row and column.
CREATE OR REPLACE FUNCTION entry_codes.is_sealed(_stored text, _property_id uuid, _column text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_temp'
AS $function$
BEGIN
  IF _stored IS NULL OR left(_stored, 5) <> 'enc1:' THEN
    RETURN false;
  END IF;
  PERFORM entry_codes.key();
  BEGIN
    PERFORM entry_codes.open(_stored, _property_id, _column);
  EXCEPTION WHEN OTHERS THEN
    RETURN false;
  END;
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION entry_codes.seal_property()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_temp'
AS $function$
BEGIN
  -- The two length limits are on what was typed, so they are checked before
  -- sealing.
  IF NEW.key_tag IS NOT NULL AND char_length(NEW.key_tag) > 40
     AND NOT entry_codes.is_sealed(NEW.key_tag, NEW.id, 'key_tag') THEN
    RAISE EXCEPTION 'properties_key_tag_length: a key tag can be up to 40 characters'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.alarm_notes IS NOT NULL AND char_length(NEW.alarm_notes) > 500
     AND NOT entry_codes.is_sealed(NEW.alarm_notes, NEW.id, 'alarm_notes') THEN
    RAISE EXCEPTION 'properties_alarm_notes_length: alarm details can be up to 500 characters'
      USING ERRCODE = 'check_violation';
  END IF;
  -- A value left as it was stays. Anything new is sealed, unless it is already
  -- this row's own sealed value (a restore, or a save that sent it back).
  IF TG_OP = 'INSERT' OR NEW.gate_code IS DISTINCT FROM OLD.gate_code THEN
    IF NOT entry_codes.is_sealed(NEW.gate_code, NEW.id, 'gate_code') THEN
      NEW.gate_code := entry_codes.seal(NEW.gate_code, NEW.id, 'gate_code');
    END IF;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.lock_box_code IS DISTINCT FROM OLD.lock_box_code THEN
    IF NOT entry_codes.is_sealed(NEW.lock_box_code, NEW.id, 'lock_box_code') THEN
      NEW.lock_box_code := entry_codes.seal(NEW.lock_box_code, NEW.id, 'lock_box_code');
    END IF;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.key_location IS DISTINCT FROM OLD.key_location THEN
    IF NOT entry_codes.is_sealed(NEW.key_location, NEW.id, 'key_location') THEN
      NEW.key_location := entry_codes.seal(NEW.key_location, NEW.id, 'key_location');
    END IF;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.key_tag IS DISTINCT FROM OLD.key_tag THEN
    IF NOT entry_codes.is_sealed(NEW.key_tag, NEW.id, 'key_tag') THEN
      NEW.key_tag := entry_codes.seal(NEW.key_tag, NEW.id, 'key_tag');
    END IF;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.alarm_notes IS DISTINCT FROM OLD.alarm_notes THEN
    IF NOT entry_codes.is_sealed(NEW.alarm_notes, NEW.id, 'alarm_notes') THEN
      NEW.alarm_notes := entry_codes.seal(NEW.alarm_notes, NEW.id, 'alarm_notes');
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA entry_codes FROM PUBLIC, anon, authenticated, service_role;

-- ── The rows that are already there ─────────────────────────────────────────
-- Writes wait while this runs; reads do not.
LOCK TABLE public.properties IN SHARE ROW EXCLUSIVE MODE;
DROP TRIGGER IF EXISTS properties_seal_entry_codes ON public.properties;

-- The stored value is longer than what was typed. The trigger holds the limit.
ALTER TABLE public.properties DROP CONSTRAINT IF EXISTS properties_key_tag_length;
ALTER TABLE public.properties ADD CONSTRAINT properties_key_tag_length
  CHECK (key_tag IS NULL OR left(key_tag, 5) = 'enc1:' OR char_length(key_tag) <= 40);
ALTER TABLE public.properties DROP CONSTRAINT IF EXISTS properties_alarm_notes_length;
ALTER TABLE public.properties ADD CONSTRAINT properties_alarm_notes_length
  CHECK (alarm_notes IS NULL OR left(alarm_notes, 5) = 'enc1:' OR char_length(alarm_notes) <= 500);

-- What each value reads as now, to compare after sealing. Gone at COMMIT.
DROP TABLE IF EXISTS pg_temp.entry_codes_before;
CREATE TEMP TABLE entry_codes_before ON COMMIT DROP AS
  SELECT p.id,
         CASE WHEN entry_codes.is_sealed(p.gate_code, p.id, 'gate_code')
              THEN entry_codes.open(p.gate_code, p.id, 'gate_code') ELSE p.gate_code END AS gate_code,
         CASE WHEN entry_codes.is_sealed(p.lock_box_code, p.id, 'lock_box_code')
              THEN entry_codes.open(p.lock_box_code, p.id, 'lock_box_code') ELSE p.lock_box_code END AS lock_box_code,
         CASE WHEN entry_codes.is_sealed(p.key_location, p.id, 'key_location')
              THEN entry_codes.open(p.key_location, p.id, 'key_location') ELSE p.key_location END AS key_location,
         CASE WHEN entry_codes.is_sealed(p.key_tag, p.id, 'key_tag')
              THEN entry_codes.open(p.key_tag, p.id, 'key_tag') ELSE p.key_tag END AS key_tag,
         CASE WHEN entry_codes.is_sealed(p.alarm_notes, p.id, 'alarm_notes')
              THEN entry_codes.open(p.alarm_notes, p.id, 'alarm_notes') ELSE p.alarm_notes END AS alarm_notes
    FROM public.properties p;

UPDATE public.properties p
   SET
       gate_code = CASE WHEN entry_codes.is_sealed(p.gate_code, p.id, 'gate_code')
         THEN p.gate_code ELSE entry_codes.seal(p.gate_code, p.id, 'gate_code') END,
       lock_box_code = CASE WHEN entry_codes.is_sealed(p.lock_box_code, p.id, 'lock_box_code')
         THEN p.lock_box_code ELSE entry_codes.seal(p.lock_box_code, p.id, 'lock_box_code') END,
       key_location = CASE WHEN entry_codes.is_sealed(p.key_location, p.id, 'key_location')
         THEN p.key_location ELSE entry_codes.seal(p.key_location, p.id, 'key_location') END,
       key_tag = CASE WHEN entry_codes.is_sealed(p.key_tag, p.id, 'key_tag')
         THEN p.key_tag ELSE entry_codes.seal(p.key_tag, p.id, 'key_tag') END,
       alarm_notes = CASE WHEN entry_codes.is_sealed(p.alarm_notes, p.id, 'alarm_notes')
         THEN p.alarm_notes ELSE entry_codes.seal(p.alarm_notes, p.id, 'alarm_notes') END
 WHERE COALESCE(p.gate_code, '') <> ''
    OR COALESCE(p.lock_box_code, '') <> ''
    OR COALESCE(p.key_location, '') <> ''
    OR COALESCE(p.key_tag, '') <> ''
    OR COALESCE(p.alarm_notes, '') <> '';

DO $verify$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public.properties p
      JOIN pg_temp.entry_codes_before b ON b.id = p.id
     WHERE entry_codes.open(p.gate_code, p.id, 'gate_code') IS DISTINCT FROM b.gate_code
        OR (COALESCE(p.gate_code, '') <> '' AND left(p.gate_code, 5) <> 'enc1:')
        OR entry_codes.open(p.lock_box_code, p.id, 'lock_box_code') IS DISTINCT FROM b.lock_box_code
        OR (COALESCE(p.lock_box_code, '') <> '' AND left(p.lock_box_code, 5) <> 'enc1:')
        OR entry_codes.open(p.key_location, p.id, 'key_location') IS DISTINCT FROM b.key_location
        OR (COALESCE(p.key_location, '') <> '' AND left(p.key_location, 5) <> 'enc1:')
        OR entry_codes.open(p.key_tag, p.id, 'key_tag') IS DISTINCT FROM b.key_tag
        OR (COALESCE(p.key_tag, '') <> '' AND left(p.key_tag, 5) <> 'enc1:')
        OR entry_codes.open(p.alarm_notes, p.id, 'alarm_notes') IS DISTINCT FROM b.alarm_notes
        OR (COALESCE(p.alarm_notes, '') <> '' AND left(p.alarm_notes, 5) <> 'enc1:')
  ) THEN
    RAISE EXCEPTION 'an entry code did not read back as it was; nothing was changed';
  END IF;
END;
$verify$;

CREATE TRIGGER properties_seal_entry_codes
  BEFORE INSERT OR UPDATE OF gate_code, lock_box_code, key_location, key_tag, alarm_notes
  ON public.properties
  FOR EACH ROW EXECUTE FUNCTION entry_codes.seal_property();

-- ── The app's server ────────────────────────────────────────────────────────
-- For the client portal and the "gate code changed" alert, which read with the
-- service role. No access rule inside: the caller has already checked whose
-- properties these are.
CREATE OR REPLACE FUNCTION public.property_codes_for_server(_property_ids uuid[])
RETURNS TABLE (property_id uuid, gate_code text, lock_box_code text, key_location text, key_tag text, alarm_notes text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT p.id,
         entry_codes.open(p.gate_code, p.id, 'gate_code'),
         entry_codes.open(p.lock_box_code, p.id, 'lock_box_code'),
         entry_codes.open(p.key_location, p.id, 'key_location'),
         entry_codes.open(p.key_tag, p.id, 'key_tag'),
         entry_codes.open(p.alarm_notes, p.id, 'alarm_notes')
    FROM public.properties p
   WHERE p.id = ANY (COALESCE(_property_ids, '{}'::uuid[]));
$function$;
REVOKE ALL ON FUNCTION public.property_codes_for_server(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.property_codes_for_server(uuid[]) TO service_role;
COMMENT ON FUNCTION public.property_codes_for_server(uuid[]) IS
  'Decrypted entry codes, service_role only. The caller checks access first. #1221.';

-- ── The three readers, as they were, opening each value ─────────────────────
-- property_access_codes and stay_access_codes: 20261112010000.
-- calendar_feed_events: 20260929050000. Grants are unchanged by REPLACE.
CREATE OR REPLACE FUNCTION public.property_access_codes(_property_ids uuid[])
RETURNS TABLE (property_id uuid, gate_code text, lock_box_code text, key_location text, key_tag text, alarm_notes text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT p.id,
         entry_codes.open(p.gate_code, p.id, 'gate_code'),
         entry_codes.open(p.lock_box_code, p.id, 'lock_box_code'),
         entry_codes.open(p.key_location, p.id, 'key_location'),
         entry_codes.open(p.key_tag, p.id, 'key_tag'),
         entry_codes.open(p.alarm_notes, p.id, 'alarm_notes')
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
    gate_code := entry_codes.open(_row.gate_code, _row.property_id, 'gate_code');
    lock_box_code := entry_codes.open(_row.lock_box_code, _row.property_id, 'lock_box_code');
    key_location := entry_codes.open(_row.key_location, _row.property_id, 'key_location');
    key_tag := entry_codes.open(_row.key_tag, _row.property_id, 'key_tag');
    alarm_notes := entry_codes.open(_row.alarm_notes, _row.property_id, 'alarm_notes');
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
               'gate_code', CASE WHEN _codes THEN entry_codes.open(p.gate_code, p.id, 'gate_code') END,
               'lock_box_code', CASE WHEN _codes THEN entry_codes.open(p.lock_box_code, p.id, 'lock_box_code') END,
               'key_location', CASE WHEN _codes THEN entry_codes.open(p.key_location, p.id, 'key_location') END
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

-- Restated so they hold from this file alone; they match what is already set.
REVOKE ALL ON FUNCTION public.property_access_codes(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.property_access_codes(uuid[]) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.stay_access_codes(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stay_access_codes(uuid[]) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.calendar_feed_events(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.calendar_feed_events(text) TO service_role;

DO $check$
DECLARE
  _fn text;
BEGIN
  FOREACH _fn IN ARRAY ARRAY['property_access_codes', 'stay_access_codes',
                             'calendar_feed_events', 'property_codes_for_server'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc
                    WHERE pronamespace = 'public'::regnamespace AND proname = _fn
                      AND prosecdef AND prosrc LIKE '%entry_codes.open(%') THEN
      RAISE EXCEPTION '% does not open the entry codes', _fn;
    END IF;
  END LOOP;
  IF has_function_privilege('authenticated', 'public.property_codes_for_server(uuid[])', 'EXECUTE')
     OR has_function_privilege('anon', 'public.property_codes_for_server(uuid[])', 'EXECUTE')
     OR has_function_privilege('anon', 'public.property_access_codes(uuid[])', 'EXECUTE')
     OR has_function_privilege('anon', 'public.stay_access_codes(uuid[])', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.calendar_feed_events(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'an entry code reader is open to a role it must not be';
  END IF;
  IF has_schema_privilege('authenticated', 'entry_codes', 'USAGE')
     OR has_schema_privilege('anon', 'entry_codes', 'USAGE')
     OR has_schema_privilege('service_role', 'entry_codes', 'USAGE') THEN
    RAISE EXCEPTION 'the entry_codes schema is open to an API role';
  END IF;
END;
$check$;

COMMIT;
