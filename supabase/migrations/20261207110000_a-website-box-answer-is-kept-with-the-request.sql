-- A website's "OK to text me" answer is kept with the request.
--
-- A business can put its own text-consent box on its own page, above the
-- embedded quote form. The page posts the answer into the form
-- (lib/host-sms-consent.ts) and it is stored here: yes or no, when the visitor
-- changed the box, the words they were shown, the page and its origin, and
-- when the server received it. NULL means the page sent nothing, which is not
-- the same as no.
--
--   leads            what the office reads, for a quote request or a signup.
--                    A lead is not a client: no sms_consent_records row and no
--                    client consent is written from it.
--   signup_requests  what the Stripe webhook provisions from. It already
--                    carries sms_consent_text and sms_consent_phone (#538);
--                    sms_consent_source says the answer came from the host
--                    page, so the client's consent says so too.
--
-- Additive and nullable. RLS is unchanged: both tables' existing policies
-- cover the new columns, and the writes are the service role's.
--
-- A yes from a form (booking, host_page) never undoes a STOP: anyone can type
-- somebody else's number into a form. The wording and time are still stored,
-- and sms_opt_out, which every send checks, stays as it was.
--
-- Nothing here sends a text or turns texting on.

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS sms_consent boolean,
  ADD COLUMN IF NOT EXISTS sms_consent_at timestamptz,
  ADD COLUMN IF NOT EXISTS sms_consent_text text,
  ADD COLUMN IF NOT EXISTS sms_consent_phone text,
  ADD COLUMN IF NOT EXISTS sms_consent_page text,
  ADD COLUMN IF NOT EXISTS sms_consent_origin text,
  ADD COLUMN IF NOT EXISTS sms_consent_received_at timestamptz,
  ADD COLUMN IF NOT EXISTS sms_consent_source text;

ALTER TABLE public.signup_requests
  ADD COLUMN IF NOT EXISTS sms_consent boolean,
  ADD COLUMN IF NOT EXISTS sms_consent_at timestamptz,
  ADD COLUMN IF NOT EXISTS sms_consent_page text,
  ADD COLUMN IF NOT EXISTS sms_consent_origin text,
  ADD COLUMN IF NOT EXISTS sms_consent_received_at timestamptz,
  ADD COLUMN IF NOT EXISTS sms_consent_source text;

COMMENT ON COLUMN public.leads.sms_consent IS
  'The website box answer: true yes, false no, NULL when the page sent none. Not client consent.';
COMMENT ON COLUMN public.leads.sms_consent_at IS
  'When the visitor last changed the box, by their browser''s clock. NULL if never touched.';
COMMENT ON COLUMN public.signup_requests.sms_consent_source IS
  '''host_page'' for a website box answer; NULL for the booking link''s own box (#538).';

ALTER TABLE public.leads DROP CONSTRAINT IF EXISTS leads_sms_consent_shape;
ALTER TABLE public.leads ADD CONSTRAINT leads_sms_consent_shape CHECK (
  (sms_consent_text IS NULL OR char_length(sms_consent_text) <= 600)
  AND (sms_consent_page IS NULL OR char_length(sms_consent_page) <= 500)
  AND (sms_consent_origin IS NULL OR char_length(sms_consent_origin) <= 300)
  AND (sms_consent_source IS NULL OR sms_consent_source = 'host_page')
);

ALTER TABLE public.signup_requests DROP CONSTRAINT IF EXISTS signup_requests_sms_consent_shape;
ALTER TABLE public.signup_requests ADD CONSTRAINT signup_requests_sms_consent_shape CHECK (
  (sms_consent_page IS NULL OR char_length(sms_consent_page) <= 500)
  AND (sms_consent_origin IS NULL OR char_length(sms_consent_origin) <= 300)
  AND (sms_consent_source IS NULL OR sms_consent_source = 'host_page')
);

-- A client provisioned from a paid signup records where the yes came from.
ALTER TABLE public.clients DROP CONSTRAINT IF EXISTS clients_sms_consent_source_check;
ALTER TABLE public.clients
  ADD CONSTRAINT clients_sms_consent_source_check
  CHECK (sms_consent_source IS NULL
         OR sms_consent_source IN ('portal', 'staff', 'import', 'reply', 'booking', 'host_page'));

-- 20261029160000's function with two changes. 'host_page' sits beside
-- 'booking': both are the service role's, after a paid signup. And neither of
-- them clears sms_opt_out; they also take it from another client of the same
-- business with the same number, so a second record cannot get round a STOP.
-- 'portal', 'staff', 'import' and 'reply' clear it as before.
CREATE OR REPLACE FUNCTION public.record_client_sms_consent(
  _client_id uuid, _text text, _source text
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE _org uuid; _phone text;
BEGIN
  SELECT organization_id, primary_phone INTO _org, _phone
    FROM public.clients WHERE id = _client_id;
  IF _org IS NULL THEN RAISE EXCEPTION 'No such client'; END IF;

  -- The portal, the booking link and a website's box have no user identity:
  -- all are the service-role client, called after a session token (portal) or
  -- a paid signup (booking, host_page) has been checked. Anything that DOES
  -- have an identity is a staff member and answers to can_write_org whatever
  -- source it claims.
  IF NOT (_source IN ('portal', 'booking', 'host_page') AND auth.uid() IS NULL)
     AND NOT public.can_write_org(auth.uid(), _org) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  IF _source NOT IN ('portal', 'staff', 'import', 'reply', 'booking', 'host_page') THEN
    RAISE EXCEPTION 'Unknown consent source: %', _source;
  END IF;
  IF _phone IS NULL THEN
    RAISE EXCEPTION 'Add a phone number before recording texting consent';
  END IF;
  IF _text IS NULL OR length(btrim(_text)) < 10 THEN
    RAISE EXCEPTION 'The consent wording must be stored with the consent';
  END IF;

  UPDATE public.clients
     SET sms_consent_at = now(),
         sms_consent_phone = _phone,
         sms_consent_text = _text,
         sms_consent_source = _source,
         sms_opt_out = CASE
           WHEN _source NOT IN ('booking', 'host_page') THEN false
           ELSE sms_opt_out OR EXISTS (
             SELECT 1 FROM public.clients other
              WHERE other.organization_id = _org
                AND other.sms_opt_out
                AND right(public.phone_digits(other.primary_phone), 10)
                    = right(public.phone_digits(_phone), 10))
         END
   WHERE id = _client_id;
END;
$$;
REVOKE ALL ON FUNCTION public.record_client_sms_consent(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_client_sms_consent(uuid, text, text) TO authenticated, service_role;

DO $check$
BEGIN
  IF has_function_privilege('anon', 'public.record_client_sms_consent(uuid, text, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'record_client_sms_consent is executable by anon';
  END IF;
END
$check$;
