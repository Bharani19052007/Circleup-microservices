-- Proposed additive migration after 014_location_cleanup_outbox.sql.
-- DO NOT apply without approval; does not modify existing outbox rows.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION group_service.review_location_cleanup(
    p_id uuid,
    p_lease uuid,
    p_reason text DEFAULT 'unsupported_operation'
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    UPDATE group_service.location_cleanup_outbox
    SET lease_token = NULL,
        outcome = 'review',
        finished_at = now(),
        last_error = left(coalesce(nullif(btrim(p_reason), ''), 'unsupported_operation'), 64)
    WHERE id = p_id
      AND lease_token = p_lease
      AND finished_at IS NULL;
    RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION group_service.claim_location_cleanup()
RETURNS SETOF group_service.location_cleanup_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    job group_service.location_cleanup_outbox;
BEGIN
    SELECT * INTO job FROM group_service.location_cleanup_outbox
    WHERE finished_at IS NULL AND available_at <= now()
    ORDER BY available_at, id LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN; END IF;

    IF job.operation NOT IN ('StopMemberLocation', 'DeleteGroupLocationData') THEN
        UPDATE group_service.location_cleanup_outbox
        SET finished_at = now(),
            outcome = 'review',
            last_error = 'unsupported_operation',
            lease_token = NULL
        WHERE id = job.id;
        RETURN;
    END IF;

    IF (job.operation = 'StopMemberLocation' AND EXISTS (
        SELECT FROM group_service.group_members WHERE group_id = job.group_id AND user_id = job.user_id
    )) OR (job.operation = 'DeleteGroupLocationData' AND EXISTS (
        SELECT FROM group_service.groups WHERE id = job.group_id
    )) THEN
        UPDATE group_service.location_cleanup_outbox
        SET finished_at = now(),
            outcome = 'review',
            last_error = 'identity_present',
            lease_token = NULL
        WHERE id = job.id;
        RETURN;
    END IF;

    RETURN QUERY UPDATE group_service.location_cleanup_outbox
        SET attempts = attempts + 1,
            lease_token = gen_random_uuid(),
            available_at = now() + interval '60 seconds'
        WHERE id = job.id RETURNING *;
END;
$$;

REVOKE ALL ON FUNCTION group_service.review_location_cleanup(uuid, uuid, text),
    group_service.claim_location_cleanup()
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION group_service.review_location_cleanup(uuid, uuid, text),
    group_service.claim_location_cleanup()
    TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
