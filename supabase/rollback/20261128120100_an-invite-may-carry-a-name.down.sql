-- Rollback for 20261128120100. Deletes the typed names; invites still work.
ALTER TABLE public.org_invites DROP CONSTRAINT IF EXISTS org_invites_invitee_name_chk;
ALTER TABLE public.org_invites DROP COLUMN IF EXISTS invitee_name;
