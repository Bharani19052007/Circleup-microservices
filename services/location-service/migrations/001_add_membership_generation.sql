-- Proposed additive migration ONLY — DO NOT apply without explicit approval.
-- Enables receiver-side membership-generation scoping in location_service so stale
-- StopMemberLocation cleanup jobs cannot delete live locations or pins created
-- after a member left and rejoined the same group (new group_members.id UUID).
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE location_service.live_locations
    ADD COLUMN IF NOT EXISTS membership_id uuid;

ALTER TABLE location_service.location_pins
    ADD COLUMN IF NOT EXISTS membership_id uuid;

CREATE INDEX IF NOT EXISTS idx_live_locations_group_user_membership
    ON location_service.live_locations (group_id, user_id, membership_id);

CREATE INDEX IF NOT EXISTS idx_location_pins_group_user_membership
    ON location_service.location_pins (group_id, user_id, membership_id);

COMMIT;
