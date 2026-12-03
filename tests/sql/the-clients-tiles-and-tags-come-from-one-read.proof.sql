-- Proof for 20261203010000: the clients tiles and tags come from one read.
-- Builds two businesses, applies the migration, and checks the answer against
-- plain queries, then every refusal, then a mutation (the guard removed)
-- to show the refusals are the guard's doing. One transaction, ROLLED BACK.
\set ON_ERROR_STOP on
\set QUIET on
SET client_min_messages TO notice;
DO $turn$ BEGIN PERFORM pg_advisory_lock(hashtext('houndstack.proof')); END $turn$;
BEGIN;

-- ── Fixture ─────────────────────────────────────────────────────────────────
-- Business A: owner (1), dispatcher (2), tech (3), a turned-off office manager (5).
-- Business B: owner (4), with a client and an open invoice A must never see.
SET LOCAL app.allow_protected_org_write = '1';
INSERT INTO auth.users (id, email, raw_user_meta_data, created_at)
SELECT ('f0000000-0000-4000-8000-000000900a0' || n)::uuid, 'p' || n || '@summary.proof.invalid',
       '{"display_name": "Person"}', now() - interval '200 days'
  FROM generate_series(1, 5) n;
INSERT INTO public.organizations (id, name, timezone) VALUES
  ('0a000000-0000-4000-8000-000000900a0a', 'Summary Proof A', 'America/Detroit'),
  ('0a000000-0000-4000-8000-000000900a0b', 'Summary Proof B', 'America/Detroit');
INSERT INTO public.user_roles (user_id, organization_id, role) VALUES
  ('f0000000-0000-4000-8000-000000900a01', '0a000000-0000-4000-8000-000000900a0a', 'owner'),
  ('f0000000-0000-4000-8000-000000900a02', '0a000000-0000-4000-8000-000000900a0a', 'dispatcher'),
  ('f0000000-0000-4000-8000-000000900a03', '0a000000-0000-4000-8000-000000900a0a', 'tech'),
  ('f0000000-0000-4000-8000-000000900a04', '0a000000-0000-4000-8000-000000900a0b', 'owner'),
  ('f0000000-0000-4000-8000-000000900a05', '0a000000-0000-4000-8000-000000900a0a', 'office_manager');
SET LOCAL app.allow_protected_org_write = '';
INSERT INTO public.staff (organization_id, user_id, role, display_name, active) VALUES
  ('0a000000-0000-4000-8000-000000900a0a', 'f0000000-0000-4000-8000-000000900a05', 'office_manager', 'Off', false);

-- A's clients, newest first by created_at:
--   c1 active, churn 70, tags {Vip, vip}; running service
--   c2 active, churn 10, tags {Dog};      only a canceled service  -> no plan
--   c3 inactive,          tags {VIP};     no service (inactive, so not "no plan")
--   c4 active,            no tags;        a service that ended yesterday -> no plan
--   c5 active, churn 60;                  a service ending tomorrow (running)
INSERT INTO public.clients (id, organization_id, account_type, display_name, active, churn_score, tags, created_at) VALUES
  ('c0000000-0000-4000-8000-000000900a01', '0a000000-0000-4000-8000-000000900a0a', 'residential', 'C1', true,  70,   ARRAY['Vip','vip'], now() - interval '1 day'),
  ('c0000000-0000-4000-8000-000000900a02', '0a000000-0000-4000-8000-000000900a0a', 'residential', 'C2', true,  10,   ARRAY['Dog'],       now() - interval '2 days'),
  ('c0000000-0000-4000-8000-000000900a03', '0a000000-0000-4000-8000-000000900a0a', 'residential', 'C3', false, NULL, ARRAY['VIP'],       now() - interval '3 days'),
  ('c0000000-0000-4000-8000-000000900a04', '0a000000-0000-4000-8000-000000900a0a', 'residential', 'C4', true,  NULL, '{}',               now() - interval '4 days'),
  ('c0000000-0000-4000-8000-000000900a05', '0a000000-0000-4000-8000-000000900a0a', 'residential', 'C5', true,  60,   '{}',               now() - interval '5 days'),
  ('c0000000-0000-4000-8000-000000900b01', '0a000000-0000-4000-8000-000000900a0b', 'residential', 'B1', true,  99,   ARRAY['Secret'],    now());
INSERT INTO public.properties (id, organization_id, client_id, street, city, postal_code)
SELECT ('d0000000-0000-4000-8000-000000900a0' || n)::uuid, c.organization_id, c.id, n || ' Elm St', 'Chicago', '60614'
  FROM public.clients c, generate_series(1, 5) n
 WHERE c.id = ('c0000000-0000-4000-8000-000000900a0' || n)::uuid;
INSERT INTO public.subscriptions (organization_id, client_id, property_id, account_type, frequency, price_cents, dog_count, status, ends_on)
SELECT c.organization_id, c.id, p.id, 'residential', 'weekly', 1000, 1, s.status::public.subscription_status, s.ends_on
  FROM (VALUES
    (1, 'active',   NULL::date),
    (2, 'canceled', NULL::date),
    (4, 'active',   current_date - 1),
    (5, 'active',   current_date + 1)) s(n, status, ends_on)
  JOIN public.clients c ON c.id = ('c0000000-0000-4000-8000-000000900a0' || s.n)::uuid
  JOIN public.properties p ON p.client_id = c.id;
-- Open invoices of A: c1 owes 10000-2000 = 8000 and has a second one covered
-- by credit (owes 0); c2 owes 5000; c3 has a paid invoice (not open) and a linked
-- deposit (not a bill). B's client has an open one too.
INSERT INTO public.invoices (id, organization_id, client_id, kind, period_end, subtotal_cents, total_cents,
                             credit_applied_cents, amount_paid_cents, status, issued_at, due_on, number) VALUES
  ('16000000-0000-4000-8000-000000900a01', '0a000000-0000-4000-8000-000000900a0a', 'c0000000-0000-4000-8000-000000900a01', 'postpaid', current_date, 10000, 10000, 2000, 0, 'open', now(), current_date + 30, 900001),
  ('16000000-0000-4000-8000-000000900a02', '0a000000-0000-4000-8000-000000900a0a', 'c0000000-0000-4000-8000-000000900a01', 'postpaid', current_date, 3000, 3000, 3000, 0, 'open', now(), current_date + 30, 900002),
  ('16000000-0000-4000-8000-000000900a03', '0a000000-0000-4000-8000-000000900a0a', 'c0000000-0000-4000-8000-000000900a02', 'postpaid', current_date, 5000, 5000, 0, 0, 'open', now(), current_date + 30, 900003),
  ('16000000-0000-4000-8000-000000900a04', '0a000000-0000-4000-8000-000000900a0a', 'c0000000-0000-4000-8000-000000900a03', 'postpaid', current_date, 4000, 4000, 0, 0, 'paid', now(), current_date + 30, 900004),
  ('16000000-0000-4000-8000-000000900b01', '0a000000-0000-4000-8000-000000900a0b', 'c0000000-0000-4000-8000-000000900b01', 'postpaid', current_date, 77000, 77000, 0, 0, 'open', now(), current_date + 30, 900005);
INSERT INTO public.invoices (id, organization_id, client_id, kind, period_end, subtotal_cents, total_cents,
                             status, issued_at, due_on, number, deposit_for_invoice_id) VALUES
  ('16000000-0000-4000-8000-000000900a05', '0a000000-0000-4000-8000-000000900a0a', 'c0000000-0000-4000-8000-000000900a03', 'postpaid', current_date, 2500, 2500,
   'open', now(), current_date + 30, 900006, '16000000-0000-4000-8000-000000900a01');

\ir ../../supabase/migrations/20261203010000_the-clients-tiles-and-tags-come-from-one-read.sql

-- Ask as person _n for business _org ('a' or 'b'): the answer, or 'REFUSED'.
CREATE FUNCTION pg_temp.ask(_n int, _org text, _anon boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE _r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN _anon THEN json_build_object('role', 'anon')::text
         ELSE json_build_object('sub', 'f0000000-0000-4000-8000-000000900a0' || _n, 'role', 'authenticated', 'aal', 'aal1')::text END, true);
  IF _anon THEN SET LOCAL ROLE anon; ELSE SET LOCAL ROLE authenticated; END IF;
  BEGIN
    _r := public.clients_summary(('0a000000-0000-4000-8000-000000900a0' || _org)::uuid, current_date);
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
    RETURN '"REFUSED"'::jsonb;
  END;
  RESET ROLE;
  RETURN _r;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.ask(int, text, boolean) TO PUBLIC;

-- ── 1. The owner's answer is what plain queries say ─────────────────────────
DO $$
DECLARE _r jsonb := pg_temp.ask(1, 'a');
BEGIN
  IF _r <> jsonb_build_object(
       'total', 5, 'active', 4, 'at_risk', 2, 'no_plan', 2,
       'outstanding_clients', 2, 'owed_total_cents', 13000,
       'tag_spellings', jsonb_build_object('vip', jsonb_build_array('Vip', 'vip', 'VIP'), 'dog', jsonb_build_array('Dog'))) THEN
    RAISE EXCEPTION 'PROOF FAILED [owner]: got %', _r;
  END IF;
  RAISE NOTICE 'ok: the owner gets the counts, the balances and the tag spellings, newest client first';
END $$;

-- ── 2. A dispatcher sees the tiles but no invoice figure ───────────────────
DO $$
DECLARE _r jsonb := pg_temp.ask(2, 'a');
BEGIN
  IF _r = '"REFUSED"'::jsonb OR (_r->>'total')::int <> 5 THEN
    RAISE EXCEPTION 'PROOF FAILED [dispatcher]: got %', _r;
  END IF;
  IF (_r->>'outstanding_clients')::int <> 0 OR (_r->>'owed_total_cents')::int <> 0 THEN
    RAISE EXCEPTION 'PROOF FAILED [dispatcher]: invoice figures leaked: %', _r;
  END IF;
  RAISE NOTICE 'ok: a dispatcher gets the tiles with zero invoice figures';
END $$;

-- ── 3. Every refusal ───────────────────────────────────────────────────────
DO $$
BEGIN
  IF pg_temp.ask(3, 'a') <> '"REFUSED"'::jsonb THEN RAISE EXCEPTION 'PROOF FAILED [tech]: not refused'; END IF;
  IF pg_temp.ask(1, 'b') <> '"REFUSED"'::jsonb THEN RAISE EXCEPTION 'PROOF FAILED [A owner reading B]: not refused'; END IF;
  IF pg_temp.ask(4, 'a') <> '"REFUSED"'::jsonb THEN RAISE EXCEPTION 'PROOF FAILED [B owner reading A]: not refused'; END IF;
  IF pg_temp.ask(5, 'a') <> '"REFUSED"'::jsonb THEN RAISE EXCEPTION 'PROOF FAILED [turned-off office manager]: not refused'; END IF;
  RAISE NOTICE 'ok: a tech, an owner of another business and a turned-off person are refused';
END $$;

DO $$
BEGIN
  -- anon cannot even execute it: a permission error, not our refusal.
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  SET LOCAL ROLE anon;
  BEGIN
    PERFORM public.clients_summary('0a000000-0000-4000-8000-000000900a0a', current_date);
    RESET ROLE;
    RAISE EXCEPTION 'PROOF FAILED [anon]: anon executed it';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
  -- The service role has no auth.uid(): refused by the function.
  SET LOCAL ROLE service_role;
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    PERFORM public.clients_summary('0a000000-0000-4000-8000-000000900a0a', current_date);
    RESET ROLE;
    RAISE EXCEPTION 'PROOF FAILED [service role]: it answered';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
  RAISE NOTICE 'ok: anon cannot execute it, and the service role (no signed-in person) is refused';
END $$;

-- ── 4. Mutation: take the permission check out, and the refusals go ─────────
DO $$
DECLARE _def text; _r jsonb;
BEGIN
  _def := pg_get_functiondef('public.clients_summary(uuid, date, integer)'::regprocedure);
  IF strpos(_def, 'OR NOT public.has_permission(_uid, _org_id, ''view_client_directory'')') = 0 THEN
    RAISE EXCEPTION 'PROOF INCONCLUSIVE [mutation]: the check was not where the proof expects';
  END IF;
  EXECUTE replace(_def, 'OR NOT public.has_permission(_uid, _org_id, ''view_client_directory'')', '');
  _r := pg_temp.ask(4, 'a');
  IF _r = '"REFUSED"'::jsonb THEN
    RAISE EXCEPTION 'PROOF INCONCLUSIVE [mutation]: B''s owner is still refused with the check removed';
  END IF;
  IF (_r->>'total')::int <> 5 THEN
    RAISE EXCEPTION 'PROOF INCONCLUSIVE [mutation]: unexpected answer %', _r;
  END IF;
  RAISE NOTICE 'ok: with the check removed another business''s owner reads A, so the check is what refuses them';
END $$;

ROLLBACK;
\echo ALL CLIENTS SUMMARY PROOFS PASSED
