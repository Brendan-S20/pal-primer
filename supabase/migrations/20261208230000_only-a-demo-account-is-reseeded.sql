-- seed_demo_org replaces every client, visit and invoice in the business it
-- names. It is granted to authenticated, and its own guard asked only whether
-- the caller was an owner or office manager there. "Demo accounts only" lived
-- in reseedDemoData, so calling the function through the API skipped it and a
-- real business could wipe its own records (#1267).
--
-- The function now asks the same question as src/lib/demo-org.ts: comped, or
-- the slug 'demo'. Everyone is asked, platform admins included. Nothing else
-- in the body changes, and the grants stay as they are.
--
-- Spliced rather than redefined, like the seeder's earlier changes, so other
-- splices into the same body survive in either order.
--
-- To undo: re-run seed_demo_org's definition without the "demo accounts only"
-- block.

DO $splice$
DECLARE
  _def text;
  -- The end of the permission check, whatever whitespace the body was stored
  -- with. The new check goes after it and before the first write.
  _after CONSTANT text :=
    $re$RAISE EXCEPTION 'Not authorized to reseed this organization';\s+END IF;$re$;
  _add CONSTANT text := $add$

  -- Demo accounts only (#1267), the rule in src/lib/demo-org.ts.
  IF NOT EXISTS (SELECT 1 FROM public.organizations
                  WHERE id = _org_id AND (is_comped OR slug = 'demo')) THEN
    RAISE EXCEPTION 'Reseeding replaces every client, visit and invoice in the organization. It is only available on demo accounts.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;$add$;
  _n integer;
BEGIN
  _def := pg_get_functiondef('public.seed_demo_org(uuid)'::regprocedure);
  IF strpos(_def, 'Demo accounts only (#1267)') > 0 THEN
    RAISE NOTICE 'seed_demo_org already refuses a non-demo business; leaving it alone.';
    RETURN;
  END IF;
  _n := regexp_count(_def, _after);
  IF _n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'seed_demo_org ends its permission check % time(s) as expected, not once; the splice anchor moved.', _n;
  END IF;
  EXECUTE regexp_replace(_def, '(' || _after || ')', '\1' || _add);
END
$splice$;

DO $verify$
DECLARE
  _src text;
BEGIN
  SELECT prosrc INTO _src FROM pg_proc WHERE oid = 'public.seed_demo_org(uuid)'::regprocedure;
  IF strpos(_src, 'Demo accounts only (#1267)') = 0
     OR strpos(_src, 'Demo accounts only (#1267)') > strpos(_src, 'UPDATE public.organizations') THEN
    RAISE EXCEPTION 'seed_demo_org does not refuse a non-demo business before its first write';
  END IF;
  IF has_function_privilege('anon', 'public.seed_demo_org(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon may execute seed_demo_org';
  END IF;
END
$verify$;
