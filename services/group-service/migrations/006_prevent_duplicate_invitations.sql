BEGIN;

-- 1. Set lock timeout
SET LOCAL lock_timeout = '5s';

-- 2. Prevent concurrent writes during migration
LOCK TABLE group_service.group_invitations
IN SHARE ROW EXCLUSIVE MODE;

-- 3. Update previously expired invitations
UPDATE group_service.group_invitations
SET status = 'EXPIRED'
WHERE status = 'PENDING'
AND invite_type IN ('EMAIL', 'PHONE')
AND expires_at <= statement_timestamp();

-- 4. Prevent duplicate pending invitations
CREATE UNIQUE INDEX uq_pending_group_recipient
ON group_service.group_invitations (
    group_id,
    invite_type,
    lower(btrim(recipient))
)
WHERE status = 'PENDING'
AND invite_type IN ('EMAIL', 'PHONE');

-- 5. Create automatic expiration function
CREATE FUNCTION group_service.expire_previous_invitation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN

    UPDATE group_service.group_invitations
    SET status = 'EXPIRED'
    WHERE group_id = NEW.group_id
    AND invite_type = NEW.invite_type
    AND lower(btrim(recipient)) =
        lower(btrim(NEW.recipient))
    AND status = 'PENDING'
    AND expires_at <= clock_timestamp();

    RETURN NEW;

END;
$$;

-- 6. Execute function before inserting invitation
CREATE TRIGGER expire_previous_invitation_before_insert
BEFORE INSERT ON group_service.group_invitations
FOR EACH ROW
WHEN (
    NEW.status = 'PENDING'
    AND NEW.invite_type IN ('EMAIL', 'PHONE')
)
EXECUTE FUNCTION
group_service.expire_previous_invitation();

COMMIT;