-- Run once as migration owner in the Group Service development database.
-- No backfill. Existing deletes and their cleanup events commit together.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- IDs must survive deletion of the source rows. No cascading references here.
CREATE TABLE group_service.location_cleanup_outbox (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    operation text NOT NULL,
    group_id uuid NOT NULL,
    user_id uuid,
    membership_id uuid,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    lease_token uuid,
    finished_at timestamptz,
    outcome text CHECK (outcome IN ('done','review','failed')),
    last_error text,
    CHECK ((finished_at IS NULL) = (outcome IS NULL)),
    CHECK ((operation = 'DeleteGroupLocationData' AND user_id IS NULL AND membership_id IS NULL)
        OR (operation = 'StopMemberLocation' AND user_id IS NOT NULL AND membership_id IS NOT NULL))
);
CREATE INDEX location_cleanup_due ON group_service.location_cleanup_outbox
    (available_at, id) WHERE finished_at IS NULL;
ALTER TABLE group_service.location_cleanup_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON group_service.location_cleanup_outbox FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON group_service.location_cleanup_outbox TO service_role;

CREATE FUNCTION group_service.enqueue_location_cleanup()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    IF TG_RELID = 'group_service.groups'::regclass THEN
        INSERT INTO group_service.location_cleanup_outbox(operation,group_id)
        VALUES ('DeleteGroupLocationData',OLD.id);
    ELSIF TG_RELID = 'group_service.group_members'::regclass THEN
        -- During ON DELETE CASCADE the parent is already gone.
        IF EXISTS (SELECT FROM group_service.groups WHERE id = OLD.group_id) THEN
            INSERT INTO group_service.location_cleanup_outbox(operation,group_id,user_id,membership_id)
            VALUES ('StopMemberLocation',OLD.group_id,OLD.user_id,OLD.id);
        END IF;
    END IF;
    RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION group_service.enqueue_location_cleanup() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER queue_location_group AFTER DELETE ON group_service.groups
FOR EACH ROW EXECUTE FUNCTION group_service.enqueue_location_cleanup();
CREATE TRIGGER queue_location_member AFTER DELETE ON group_service.group_members
FOR EACH ROW EXECUTE FUNCTION group_service.enqueue_location_cleanup();

-- Claim one job. A crashed worker's lease becomes available after 60 seconds.
CREATE FUNCTION group_service.claim_location_cleanup()
RETURNS SETOF group_service.location_cleanup_outbox
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    job group_service.location_cleanup_outbox;
BEGIN
    SELECT * INTO job FROM group_service.location_cleanup_outbox
    WHERE finished_at IS NULL AND available_at <= now()
    ORDER BY available_at,id LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN; END IF;
    -- Avoid sending stale cleanup for a new membership or a reused group ID.
    IF (job.operation = 'StopMemberLocation' AND EXISTS (
        SELECT FROM group_service.group_members WHERE group_id=job.group_id AND user_id=job.user_id
    )) OR (job.operation = 'DeleteGroupLocationData' AND EXISTS (
        SELECT FROM group_service.groups WHERE id=job.group_id
    )) THEN
        UPDATE group_service.location_cleanup_outbox SET finished_at=now(),outcome='review',
            last_error='identity_present',lease_token=NULL WHERE id=job.id;
        RETURN;
    END IF;
    RETURN QUERY UPDATE group_service.location_cleanup_outbox
        SET attempts=attempts+1,lease_token=gen_random_uuid(),available_at=now()+interval '60 seconds'
        WHERE id=job.id RETURNING *;
END;
$$;

CREATE FUNCTION group_service.finish_location_cleanup(p_id uuid,p_lease uuid,p_ok boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    IF p_ok IS NULL THEN RAISE EXCEPTION 'Missing result'; END IF;
    UPDATE group_service.location_cleanup_outbox
    SET lease_token=NULL,
        outcome=CASE WHEN p_ok THEN 'done' WHEN attempts>=8 THEN 'failed' END,
        finished_at=CASE WHEN p_ok OR attempts>=8 THEN now() END,
        last_error=CASE WHEN NOT p_ok THEN 'delivery_failed' END,
        available_at=now()+make_interval(secs=>least(600,5*(2^least(attempts-1,7)))::double precision)
    WHERE id=p_id AND lease_token=p_lease AND finished_at IS NULL;
    RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION group_service.claim_location_cleanup(),
    group_service.finish_location_cleanup(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION group_service.claim_location_cleanup(),
    group_service.finish_location_cleanup(uuid,uuid,boolean) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
