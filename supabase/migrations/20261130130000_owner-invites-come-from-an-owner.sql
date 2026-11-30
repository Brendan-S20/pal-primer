-- Owner invites come from an owner.
--
-- PROPOSED MIGRATION. File only: not applied to any live database by the
-- change that adds it.
--
-- org_invites_manage lets an owner or an office manager write the business's
-- invitations, whatever the role. These two restrictive policies narrow one
-- case: an invitation for the owner role is written by an owner. Every other
-- role is as before, and an office manager may still revoke any invitation.
--
-- createOrgInvite does not offer the owner role, and
-- provision_franchise_location (SECURITY DEFINER) already requires an owner.

DROP POLICY IF EXISTS "an owner invite is added by an owner" ON public.org_invites;
CREATE POLICY "an owner invite is added by an owner" ON public.org_invites
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (role <> 'owner'::public.app_role
    OR public.has_role((SELECT auth.uid()), organization_id, 'owner'::public.app_role));

-- USING (true): which rows may be updated stays org_invites_manage's answer.
-- The check is on the row as it would be saved.
DROP POLICY IF EXISTS "an owner invite is changed by an owner" ON public.org_invites;
CREATE POLICY "an owner invite is changed by an owner" ON public.org_invites
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (true)
  WITH CHECK (role <> 'owner'::public.app_role
    OR status = 'revoked'
    OR public.has_role((SELECT auth.uid()), organization_id, 'owner'::public.app_role));

DO $verify$
BEGIN
  IF (SELECT count(*) FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'org_invites'
         AND policyname IN ('an owner invite is added by an owner',
                            'an owner invite is changed by an owner')
         AND permissive = 'RESTRICTIVE') <> 2 THEN
    RAISE EXCEPTION 'org_invites does not carry both owner-invite policies';
  END IF;
END
$verify$;
