-- Owner invites are read by an owner.
--
-- PROPOSED MIGRATION. File only: not applied to any live database by the
-- change that adds it. Goes after 20261130130000.
--
-- An invitation's token is enough to join with its role, and signing up with
-- it needs nothing else for an address that has no account yet. An office
-- manager holds manage_users, so org_invites_manage let them read the token
-- of an owner invite. This hides the whole row from anyone who is not an
-- owner of that business. It also means they can no longer revoke or delete
-- one by naming it: an UPDATE or DELETE only reaches rows the caller reads.
-- Every other role's invitations are unchanged. The server and the definer
-- functions that accept and create invitations are not subject to it.

DROP POLICY IF EXISTS "an owner invite is read by an owner" ON public.org_invites;
CREATE POLICY "an owner invite is read by an owner" ON public.org_invites
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (
    role <> 'owner'::public.app_role
    OR public.has_role((SELECT auth.uid()), organization_id, 'owner'::public.app_role)
  );

DO $verify$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies
                  WHERE schemaname = 'public' AND tablename = 'org_invites'
                    AND policyname = 'an owner invite is read by an owner'
                    AND permissive = 'RESTRICTIVE' AND cmd = 'SELECT') THEN
    RAISE EXCEPTION 'the owner-invite read rule is missing';
  END IF;
END
$verify$;
