-- The /clients tiles and tags come from one read (Refs #900).
--
-- PROPOSED MIGRATION. File only: not applied to any live database by the
-- change that adds it. The app works without it (see the fallback in
-- loadClientsSummary) and starts using it once it exists.
--
-- A cold /clients load asks for the tiles over the list and the tags in use
-- with ten requests: four identical `running:subscriptions` counts, five
-- pages of the clients' tags (the book is read a thousand rows at a time) and
-- the open invoices. This is the same answer from one function call.
--
-- The answer is the one src/lib/clients.functions.ts loadClientsSummary gave:
--   total / active / at_risk / no_plan  the four counts. A "no plan" client is
--                                       active with no service that is not
--                                       canceled and has no end date, or an
--                                       end date after _today (the query-side
--                                       twin of isServiceEnded).
--   outstanding_clients / owed_total_cents
--                                       open invoices, less credit applied and
--                                       payments made (invoiceDueCents), a
--                                       linked deposit left out, summed per
--                                       client; a client counts when the sum is
--                                       above zero. Zero and zero for anyone
--                                       who may not see invoices.
--   tag_spellings                       every tag in use: lower-cased tag ->
--                                       the spellings it was written with,
--                                       first seen first (newest client first),
--                                       at most 20 each. The page spells a tag
--                                       as its first one and sorts them.
--
-- WHO MAY CALL IT. SECURITY DEFINER reads past row-level security, so the
-- function does the checking RLS would have done, and it does it first:
--   * a signed-in caller only: auth.uid() is null for anon and for the service
--     role, which are refused;
--   * has_permission(auth.uid(), _org_id, 'view_client_directory'), the matrix
--     the app and the policies read, with the business's own overrides, the
--     second-step check and the turned-off check. An organization the caller
--     does not belong to answers the same refusal as a role without the
--     permission, so the function says nothing about whether it exists;
--   * invoices need manage_client_billing or view_financials, as the
--     invoices policy does; without either, the invoice figures are zero.
-- It reads only rows of _org_id. Nothing is written. EXECUTE is revoked from
-- PUBLIC and anon and granted to authenticated.
--
-- The app calls it with the person's own key, so auth.uid() is the person.
-- Rollback: supabase/rollback/20261203010000_the-clients-tiles-and-tags-come-from-one-read.down.sql

CREATE OR REPLACE FUNCTION public.clients_summary(
  _org_id uuid,
  _today date,
  _at_risk_score integer DEFAULT 60
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  _uid uuid := auth.uid();
  _sees_invoices boolean;
  _total bigint;
  _active bigint;
  _at_risk bigint;
  _no_plan bigint;
  _outstanding bigint := 0;
  _owed bigint := 0;
  _spellings jsonb;
BEGIN
  IF _uid IS NULL
     OR _org_id IS NULL
     OR _today IS NULL
     OR _at_risk_score IS NULL
     OR NOT public.has_permission(_uid, _org_id, 'view_client_directory') THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT count(*),
         count(*) FILTER (WHERE c.active),
         count(*) FILTER (WHERE c.churn_score >= _at_risk_score),
         count(*) FILTER (
           WHERE c.active
             AND NOT EXISTS (
               SELECT 1 FROM public.subscriptions s
                WHERE s.client_id = c.id
                  AND s.status <> 'canceled'
                  AND (s.ends_on IS NULL OR s.ends_on > _today)))
    INTO _total, _active, _at_risk, _no_plan
    FROM public.clients c
   WHERE c.organization_id = _org_id;

  _sees_invoices := public.has_permission(_uid, _org_id, 'manage_client_billing')
                 OR public.has_permission(_uid, _org_id, 'view_financials');
  IF _sees_invoices THEN
    SELECT count(*), COALESCE(sum(owed), 0)
      INTO _outstanding, _owed
      FROM (
        SELECT sum(GREATEST(i.total_cents - i.credit_applied_cents - i.amount_paid_cents, 0)) AS owed
          FROM public.invoices i
         WHERE i.organization_id = _org_id
           AND i.status = 'open'
           AND i.deposit_for_invoice_id IS NULL
         GROUP BY i.client_id
      ) per_client
     WHERE owed > 0;
  END IF;

  WITH flat AS (
    SELECT u.tag,
           row_number() OVER (ORDER BY c.created_at DESC, c.id, u.ord) AS rn
      FROM public.clients c
     CROSS JOIN LATERAL unnest(c.tags) WITH ORDINALITY AS u(tag, ord)
     WHERE c.organization_id = _org_id
       AND u.tag IS NOT NULL
  ), spelled AS (
    SELECT lower(tag) AS lc, tag, min(rn) AS first_rn
      FROM flat
     GROUP BY lower(tag), tag
  ), per_tag AS (
    SELECT lc, (array_agg(tag ORDER BY first_rn))[1:20] AS spellings
      FROM spelled
     GROUP BY lc
  )
  SELECT COALESCE(jsonb_object_agg(lc, to_jsonb(spellings)), '{}'::jsonb)
    INTO _spellings
    FROM per_tag;

  RETURN jsonb_build_object(
    'total', _total,
    'active', _active,
    'at_risk', _at_risk,
    'no_plan', _no_plan,
    'outstanding_clients', _outstanding,
    'owed_total_cents', _owed,
    'tag_spellings', _spellings
  );
END
$fn$;

REVOKE ALL ON FUNCTION public.clients_summary(uuid, date, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clients_summary(uuid, date, integer) TO authenticated;

COMMENT ON FUNCTION public.clients_summary(uuid, date, integer) IS
  'The /clients tiles and tag spellings for one business in one read (#900). SECURITY DEFINER: refuses anyone without view_client_directory in _org_id (has_permission, with overrides) and returns zero invoice figures without manage_client_billing or view_financials. Same answer as loadClientsSummary in src/lib/clients.functions.ts.';

-- ── What this file establishes, checked from any starting state ───────────
DO $verify$
DECLARE
  _fn constant regprocedure := 'public.clients_summary(uuid, date, integer)'::regprocedure;
  _src text;
BEGIN
  SELECT prosrc INTO _src FROM pg_proc WHERE oid = _fn;
  IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = _fn) THEN
    RAISE EXCEPTION 'clients_summary is not SECURITY DEFINER';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = _fn AND proconfig @> ARRAY['search_path=pg_catalog, public']) THEN
    RAISE EXCEPTION 'clients_summary has no pinned search_path';
  END IF;
  IF strpos(_src, 'auth.uid()') = 0
     OR strpos(_src, 'has_permission(_uid, _org_id, ''view_client_directory'')') = 0 THEN
    RAISE EXCEPTION 'clients_summary does not check the caller before it reads';
  END IF;
  IF has_function_privilege('anon', _fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'anon can execute clients_summary';
  END IF;
  IF has_function_privilege('public', _fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'PUBLIC can execute clients_summary';
  END IF;
  IF NOT has_function_privilege('authenticated', _fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated cannot execute clients_summary';
  END IF;
END
$verify$;
