-- An invite may carry the person's name to the join screen (#1030).
--
-- PROPOSED MIGRATION. File only: not applied to any live database by the
-- change that adds it. Brendan signs off before it reaches production.
--
-- Optional. The app works with or without this column: until it exists, an
-- invite is created without the name. org_invites keeps its existing grants
-- and row-level security, which cover the new column.

ALTER TABLE public.org_invites ADD COLUMN IF NOT EXISTS invitee_name text;

ALTER TABLE public.org_invites DROP CONSTRAINT IF EXISTS org_invites_invitee_name_chk;
ALTER TABLE public.org_invites ADD CONSTRAINT org_invites_invitee_name_chk
  CHECK (invitee_name IS NULL OR char_length(btrim(invitee_name)) BETWEEN 1 AND 80);

COMMENT ON COLUMN public.org_invites.invitee_name IS
  'The name the inviter typed, offered as a starting value on the join screen. The person may change it. #1030';
