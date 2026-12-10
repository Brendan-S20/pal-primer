-- #1270. After "Update password" a new owner waited about 5 s on live (7 s
-- before #1272). What is left is a chain of server round trips after the
-- organization exists: the membership read, the invite check, the marker, the
-- contact email and phone, the coupon. Each is a trip to the database.
--
-- This puts them in ONE function, so the app makes one call. Behaviour is the
-- one bootstrapOrganization has today, step for step:
--   * an address with a pending invitation, and no business of its own yet,
--     is refused BEFORE a business is made (same sentence);
--   * bootstrap_organization runs as it did (idempotent; a platform admin
--     gets NULL back and nothing else is written);
--   * the sign-up address becomes organizations.contact_email, and the typed
--     number fills organizations.contact_phone and staff.phone, only where
--     they are blank (NULL or ''), and only with 7+ digits;
--   * the contact write is the ONLY step that can fail the signup. It is
--     caught here and returned as contact_error, so the business and owner
--     stay (exactly as before: the app throws, the person retries, and the
--     retry is a no-op for what already landed);
--   * the signup marker is cleared, and the coupon kept once (only while
--     empty) with its audit row; neither can ever fail the signup.
-- The requested service line (a non-default line only) is NOT in here: it
-- seeds services and training packages in app code and stays there, run
-- after this call, best effort, as now.
--
-- Writes the contact, coupon and audit rows only when auth.uid() is an OWNER of
-- the business returned (any other member gets the id back, nothing written),
-- and ignores a phone longer than 40 characters (as bootstrapSchema does).
-- Acts only for auth.uid() and the business just made or found for them.
-- Callable by signed-in users only. The app falls back to the old path while
-- this is not applied (PGRST202 / 42883).

BEGIN;

CREATE OR REPLACE FUNCTION public.bootstrap_organization_and_finish(
  _org_name text,
  _display_name text DEFAULT NULL,
  _ref_code text DEFAULT NULL,
  _utm jsonb DEFAULT NULL,
  _timezone text DEFAULT NULL,
  _phone text DEFAULT NULL,
  _coupon_code text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _org_id uuid;
  _email text;
  _was_member boolean;
  _business text;
  _phone_clean text;
  _contact_error text := NULL;
  _promo_stored boolean := NULL;
  _marker_cleared boolean := false;
  _n integer;
  _is_owner boolean := false;
  _coupon text := NULLIF(trim(COALESCE(_coupon_code, '')), '');
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF _coupon IS NOT NULL AND char_length(_coupon) > 40 THEN
    RAISE EXCEPTION 'The promo code is too long.' USING ERRCODE = 'check_violation';
  END IF;

  SELECT lower(u.email) INTO _email FROM auth.users u WHERE u.id = _uid;
  _was_member := EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _uid);

  -- An invited address never gets a business of its own by accident (#568).
  IF NOT _was_member AND _email IS NOT NULL THEN
    SELECT o.name INTO _business
      FROM public.org_invites i
      LEFT JOIN public.organizations o ON o.id = i.organization_id
     WHERE i.email ILIKE replace(replace(replace(_email, '\', '\\'), '%', '\%'), '_', '\_')
       AND i.status = 'pending'
       AND i.expires_at > now()
     LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'This email has a pending invitation to join %. Open the link in that invitation email to join, or ask them to cancel the invitation first.',
        COALESCE(_business, 'a business');
    END IF;
  END IF;

  _org_id := public.bootstrap_organization(_org_name, _display_name, _ref_code, _utm, _timezone);

  IF _org_id IS NOT NULL THEN
    -- Only an owner of this business may fill its contact or coupon fields: an
    -- existing member (a tech, say) gets the id back and nothing is written.
    _is_owner := EXISTS (SELECT 1 FROM public.user_roles
                          WHERE user_id = _uid AND organization_id = _org_id
                            AND role = 'owner');

    -- The contact write: the one step that may fail the signup.
    BEGIN
      IF _is_owner AND _email IS NOT NULL AND trim(_email) <> '' THEN
        UPDATE public.organizations SET contact_email = trim(_email)
         WHERE id = _org_id AND contact_email IS NULL;
      END IF;
      _phone_clean := trim(COALESCE(_phone, ''));
      IF _is_owner AND char_length(_phone_clean) <= 40
         AND length(regexp_replace(_phone_clean, '\D', '', 'g')) >= 7 THEN
        UPDATE public.organizations SET contact_phone = _phone_clean
         WHERE id = _org_id AND (contact_phone IS NULL OR contact_phone = '');
        UPDATE public.staff SET phone = _phone_clean
         WHERE organization_id = _org_id AND user_id = _uid
           AND (phone IS NULL OR phone = '');
      END IF;
    EXCEPTION WHEN OTHERS THEN
      _contact_error := SQLERRM;
    END;

    -- The signup is finished (#765): clear the marker. Best effort.
    BEGIN
      UPDATE auth.users
         SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb)
                                 || jsonb_build_object('signup_org_pending', false),
             updated_at = now()
       WHERE id = _uid;
      _marker_cleared := true;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'clearing the signup marker failed (%)', SQLSTATE;
    END;

    -- Coupon capture: only while empty; audited. Never fails the signup.
    IF _coupon IS NOT NULL AND _is_owner THEN
      _promo_stored := false;
      BEGIN
        UPDATE public.organizations SET signup_promo_code = _coupon
         WHERE id = _org_id AND signup_promo_code IS NULL;
        GET DIAGNOSTICS _n = ROW_COUNT;
        IF _n > 0 THEN
          _promo_stored := true;
          INSERT INTO public.platform_admin_audit(actor_user_id, organization_id, action, after_json)
          VALUES (_uid, _org_id, 'signup_promo_captured', jsonb_build_object('code', _coupon));
        ELSE
          _promo_stored := EXISTS (SELECT 1 FROM public.organizations
                                    WHERE id = _org_id AND COALESCE(signup_promo_code, '') <> '');
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'signup promo capture failed (%)', SQLSTATE;
        _promo_stored := false;
      END;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'organization_id', _org_id,
    'was_member', _was_member,
    'promo_stored', _promo_stored,
    'marker_cleared', _marker_cleared,
    'contact_error', _contact_error
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.bootstrap_organization_and_finish(text, text, text, jsonb, text, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bootstrap_organization_and_finish(text, text, text, jsonb, text, text, text)
  TO authenticated;

COMMENT ON FUNCTION public.bootstrap_organization_and_finish(text, text, text, jsonb, text, text, text) IS
  'bootstrap_organization plus the invite check, contact email/phone, signup marker and coupon capture, in one call, for auth.uid() only. #1270.';

DO $check$
DECLARE
  _sig CONSTANT text := 'public.bootstrap_organization_and_finish(text,text,text,jsonb,text,text,text)';
  _src text;
BEGIN
  SELECT p.prosrc INTO _src FROM pg_proc p WHERE p.oid = _sig::regprocedure;
  IF NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = _sig::regprocedure) THEN
    RAISE EXCEPTION 'bootstrap_organization_and_finish is not SECURITY DEFINER';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = _sig::regprocedure
                    AND p.proconfig @> ARRAY['search_path=public, pg_temp']) THEN
    RAISE EXCEPTION 'bootstrap_organization_and_finish does not pin its search_path';
  END IF;
  -- Who it acts for is auth.uid(); no argument names a user or a business.
  IF _src NOT LIKE '%_uid uuid := auth.uid()%'
     OR EXISTS (SELECT 1 FROM pg_proc p, unnest(COALESCE(p.proargnames, '{}'::text[])) a(n)
                 WHERE p.oid = _sig::regprocedure AND (a.n ~* 'user|uid|org_id|organization_id')) THEN
    RAISE EXCEPTION 'bootstrap_organization_and_finish must act only for auth.uid()';
  END IF;
  -- Writes are owner-only and the phone is capped.
  IF _src NOT LIKE '%_is_owner boolean%'
     OR _src NOT LIKE '%AND role = ''owner''%'
     OR _src NOT LIKE '%IF _is_owner AND%'
     OR _src NOT LIKE '%_coupon IS NOT NULL AND _is_owner%'
     OR _src NOT LIKE '%char_length(_phone_clean) <= 40%' THEN
    RAISE EXCEPTION 'bootstrap_organization_and_finish must write only for an owner and cap the phone at 40';
  END IF;
  IF has_function_privilege('anon', _sig, 'EXECUTE')
     OR has_function_privilege('public', _sig, 'EXECUTE') THEN
    RAISE EXCEPTION 'bootstrap_organization_and_finish is open to anon or public';
  END IF;
  IF NOT has_function_privilege('authenticated', _sig, 'EXECUTE') THEN
    RAISE EXCEPTION 'bootstrap_organization_and_finish is not callable by authenticated';
  END IF;
END;
$check$;

COMMIT;
