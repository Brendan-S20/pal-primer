-- A client signs the business's own terms in the portal.
--
-- PROPOSED MIGRATION. File only: not applied to any live database by the
-- change that adds it. Goes after 20261207110000.
--
-- client_agreements      what the business wrote. HoundStack writes no wording.
--                        A change to the title or text is a new version.
-- agreement_signatures   one signed copy: the exact title and text, its
--                        SHA-256, the typed name and when.
--
-- A signed copy is written only by portal_sign_agreement(), which the server
-- calls after checking the client's portal sign-in. No app role may insert,
-- update or delete one, and a delete that arrives by cascade (a client being
-- removed) is refused. The exceptions are the account purge, which removes a
-- closed business's personal data, the removal of the business itself, and the
-- demo reseed, which replaces a demo account's made-up clients.
--
-- Staff read a copy under the same rule as the client record it belongs to
-- (may_read_client). The client reads their own through the server, scoped to
-- their portal session. The caller's address and browser are kept as the
-- portal sign-in already keeps them: no signed-in user can read those two.
--
-- Until this runs the app hides agreements and says so in Settings.
--
-- To undo (this destroys every signed copy):
--   DROP TABLE public.agreement_signatures, public.client_agreements;
--   DROP FUNCTION public.portal_sign_agreement(uuid, uuid, integer, text, text, text);
--   DROP FUNCTION public.client_agreements_before_write();
--   DROP FUNCTION public.agreement_signatures_are_kept();
--   and re-run the latest seed_demo_org definition from before this file.

CREATE TABLE IF NOT EXISTS public.client_agreements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  body text NOT NULL CHECK (char_length(btrim(body)) >= 1 AND char_length(body) <= 20000),
  required_before_first_visit boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS client_agreements_org_idx
  ON public.client_agreements (organization_id);

CREATE TABLE IF NOT EXISTS public.agreement_signatures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  agreement_id uuid NOT NULL REFERENCES public.client_agreements(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version >= 1),
  title text NOT NULL,
  body text NOT NULL,
  body_sha256 text NOT NULL,
  signer_name text NOT NULL CHECK (char_length(btrim(signer_name)) BETWEEN 2 AND 120),
  signed_at timestamptz NOT NULL DEFAULT now(),
  ip text CHECK (char_length(ip) <= 100),
  user_agent text CHECK (char_length(user_agent) <= 500),
  CONSTRAINT agreement_signatures_hash_is_of_the_body
    CHECK (body_sha256 = encode(sha256(convert_to(body, 'UTF8')), 'hex')),
  CONSTRAINT agreement_signatures_one_per_version UNIQUE (client_id, agreement_id, version)
);
CREATE INDEX IF NOT EXISTS agreement_signatures_org_idx
  ON public.agreement_signatures (organization_id);
CREATE INDEX IF NOT EXISTS agreement_signatures_agreement_idx
  ON public.agreement_signatures (agreement_id);

-- ── A new wording is a new version, whatever the caller sends ─────────────
CREATE OR REPLACE FUNCTION public.client_agreements_before_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.version := 1;
    NEW.created_at := now();
  ELSE
    IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
      RAISE EXCEPTION 'An agreement cannot move to another business';
    END IF;
    NEW.version := OLD.version
      + CASE WHEN NEW.title IS DISTINCT FROM OLD.title OR NEW.body IS DISTINCT FROM OLD.body
             THEN 1 ELSE 0 END;
    NEW.created_at := OLD.created_at;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.client_agreements_before_write() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS client_agreements_before_write ON public.client_agreements;
CREATE TRIGGER client_agreements_before_write BEFORE INSERT OR UPDATE ON public.client_agreements
  FOR EACH ROW EXECUTE FUNCTION public.client_agreements_before_write();

-- ── A signed copy stays ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.agreement_signatures_are_kept()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (
    -- purge_locked_account and the demo reseed set this around their delete.
    current_setting('app.allow_protected_org_write', true) = '1'
    -- The business itself is being removed.
    OR NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = OLD.organization_id)
  ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'A signed agreement stays on the client record. Mark the client inactive instead.'
    USING ERRCODE = 'restrict_violation';
END;
$$;
REVOKE ALL ON FUNCTION public.agreement_signatures_are_kept() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS agreement_signatures_are_kept ON public.agreement_signatures;
CREATE TRIGGER agreement_signatures_are_kept BEFORE UPDATE OR DELETE ON public.agreement_signatures
  FOR EACH ROW EXECUTE FUNCTION public.agreement_signatures_are_kept();

-- ── Who reads and writes ──────────────────────────────────────────────────
ALTER TABLE public.client_agreements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agreement_signatures ENABLE ROW LEVEL SECURITY;
SELECT public.require_mfa_policy('public.client_agreements');
SELECT public.require_mfa_policy('public.agreement_signatures');

REVOKE ALL ON public.client_agreements FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.client_agreements TO authenticated;
GRANT ALL ON public.client_agreements TO service_role;

DROP POLICY IF EXISTS "Staff read their business's agreements" ON public.client_agreements;
CREATE POLICY "Staff read their business's agreements" ON public.client_agreements
  FOR SELECT TO authenticated
  USING (public.is_org_member((SELECT auth.uid()), organization_id));
DROP POLICY IF EXISTS "Settings managers add agreements" ON public.client_agreements;
CREATE POLICY "Settings managers add agreements" ON public.client_agreements
  FOR INSERT TO authenticated
  WITH CHECK (public.has_permission((SELECT auth.uid()), organization_id, 'manage_settings'));
DROP POLICY IF EXISTS "Settings managers change agreements" ON public.client_agreements;
CREATE POLICY "Settings managers change agreements" ON public.client_agreements
  FOR UPDATE TO authenticated
  USING (public.has_permission((SELECT auth.uid()), organization_id, 'manage_settings'))
  WITH CHECK (public.has_permission((SELECT auth.uid()), organization_id, 'manage_settings'));

REVOKE ALL ON public.agreement_signatures FROM PUBLIC, anon, authenticated, service_role;
-- Every column but ip and user_agent.
GRANT SELECT (id, organization_id, client_id, agreement_id, version, title, body,
              body_sha256, signer_name, signed_at)
  ON public.agreement_signatures TO authenticated;
GRANT SELECT ON public.agreement_signatures TO service_role;

DROP POLICY IF EXISTS "Staff read signed copies for clients they may see" ON public.agreement_signatures;
CREATE POLICY "Staff read signed copies for clients they may see" ON public.agreement_signatures
  FOR SELECT TO authenticated
  USING (
    public.is_org_member((SELECT auth.uid()), organization_id)
    AND public.may_read_client(client_id)
  );

-- ── The one way a signed copy is made ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.portal_sign_agreement(
  _client_id uuid,
  _agreement_id uuid,
  _version integer,
  _signer_name text,
  _ip text DEFAULT NULL,
  _user_agent text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _a public.client_agreements%ROWTYPE;
  _name text := btrim(coalesce(_signer_name, ''));
  _id uuid;
BEGIN
  -- FOR SHARE holds the wording still until the copy is written.
  SELECT a.* INTO _a
    FROM public.client_agreements a
    JOIN public.clients c ON c.organization_id = a.organization_id
   WHERE a.id = _agreement_id AND a.active AND c.id = _client_id AND c.active
     FOR SHARE OF a;
  IF NOT FOUND THEN RAISE EXCEPTION 'AGREEMENT_UNAVAILABLE'; END IF;
  -- The client signs the words they were shown, or nothing.
  IF _a.version IS DISTINCT FROM _version THEN RAISE EXCEPTION 'AGREEMENT_CHANGED'; END IF;
  IF char_length(_name) NOT BETWEEN 2 AND 120 THEN RAISE EXCEPTION 'AGREEMENT_NAME'; END IF;

  INSERT INTO public.agreement_signatures
    (organization_id, client_id, agreement_id, version, title, body, body_sha256,
     signer_name, ip, user_agent)
  VALUES
    (_a.organization_id, _client_id, _a.id, _a.version, _a.title, _a.body,
     encode(sha256(convert_to(_a.body, 'UTF8')), 'hex'),
     _name, left(_ip, 100), left(_user_agent, 500))
  ON CONFLICT (client_id, agreement_id, version) DO NOTHING
  RETURNING id INTO _id;

  IF _id IS NULL THEN
    SELECT s.id INTO _id FROM public.agreement_signatures s
     WHERE s.client_id = _client_id AND s.agreement_id = _a.id AND s.version = _a.version;
  END IF;
  RETURN _id;
END;
$$;
REVOKE ALL ON FUNCTION public.portal_sign_agreement(uuid, uuid, integer, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.portal_sign_agreement(uuid, uuid, integer, text, text, text)
  TO service_role;

-- ── The demo reseed clears a demo account's own signed copies ─────────────
-- seed_demo_org deletes the account's clients, which a signed copy refuses.
-- Only an account the app counts as a demo (demo-org.ts: comped, or the slug
-- 'demo') has its copies cleared first. Anyone else calling the function is
-- still refused and loses nothing.
DO $splice$
DECLARE
  _def text;
  _from CONSTANT text := 'DELETE FROM public.clients       WHERE organization_id = _org_id;';
  _add CONSTANT text := $add$IF EXISTS (SELECT 1 FROM public.organizations
              WHERE id = _org_id AND (is_comped OR slug = 'demo')) THEN
    PERFORM set_config('app.allow_protected_org_write', '1', true);
    DELETE FROM public.agreement_signatures WHERE organization_id = _org_id;
    PERFORM set_config('app.allow_protected_org_write', '', true);
  END IF;
  $add$;
  _n integer;
BEGIN
  _def := pg_get_functiondef('public.seed_demo_org(uuid)'::regprocedure);
  IF strpos(_def, 'DELETE FROM public.agreement_signatures') > 0 THEN
    RAISE NOTICE 'seed_demo_org already clears demo signatures; leaving it alone.';
    RETURN;
  END IF;
  _n := (length(_def) - length(replace(_def, _from, ''))) / length(_from);
  IF _n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'seed_demo_org deletes clients % time(s) as expected, not once; the splice anchor moved.', _n;
  END IF;
  EXECUTE replace(_def, _from, _add || _from);
END
$splice$;

DO $verify$
BEGIN
  IF has_table_privilege('authenticated', 'public.agreement_signatures', 'INSERT,UPDATE,DELETE,TRUNCATE')
     OR has_table_privilege('service_role', 'public.agreement_signatures', 'INSERT,UPDATE,DELETE,TRUNCATE')
     OR has_table_privilege('anon', 'public.agreement_signatures', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('anon', 'public.client_agreements', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated', 'public.client_agreements', 'DELETE,TRUNCATE')
     OR has_column_privilege('authenticated', 'public.agreement_signatures', 'ip', 'SELECT')
     OR has_column_privilege('authenticated', 'public.agreement_signatures', 'user_agent', 'SELECT') THEN
    RAISE EXCEPTION 'agreement tables grant more than intended';
  END IF;
  IF has_function_privilege('anon', 'public.portal_sign_agreement(uuid,uuid,integer,text,text,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.portal_sign_agreement(uuid,uuid,integer,text,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'only the server may sign an agreement';
  END IF;
  IF (SELECT count(*) FROM pg_class
       WHERE oid IN ('public.client_agreements'::regclass, 'public.agreement_signatures'::regclass)
         AND relrowsecurity) <> 2 THEN
    RAISE EXCEPTION 'row level security is off on an agreement table';
  END IF;
  IF strpos(pg_get_functiondef('public.seed_demo_org(uuid)'::regprocedure),
            'DELETE FROM public.agreement_signatures') = 0
     OR has_function_privilege('anon', 'public.seed_demo_org(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'the demo reseed was not updated as intended';
  END IF;
END
$verify$;
