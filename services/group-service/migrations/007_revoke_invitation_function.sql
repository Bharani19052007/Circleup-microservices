BEGIN;

CREATE OR REPLACE FUNCTION group_service.revoke_invitation(
    p_invitation_id UUID,
    p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE

    v_invitation group_service.group_invitations;

BEGIN

    -- 1. Validate authenticated user
    IF p_user_id IS NULL THEN
        RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
    END IF;

    -- 2. Verify group ownership and lock records
    SELECT i.*
    INTO v_invitation
    FROM group_service.group_invitations i
    JOIN group_service.groups g
        ON g.id = i.group_id
    WHERE i.id = p_invitation_id
    AND g.owner_id = p_user_id
    FOR UPDATE OF i, g;

    -- 3. Check invitation existence and ownership
    IF NOT FOUND THEN
        RAISE EXCEPTION 'INVITATION_NOT_FOUND';
    END IF;

    -- 4. Check expired status
    IF v_invitation.status = 'EXPIRED' THEN
        RAISE EXCEPTION 'INVITATION_EXPIRED';
    END IF;

    -- 5. Check previously processed invitations
    IF v_invitation.status <> 'PENDING' THEN

        RAISE EXCEPTION
            'INVITATION_ALREADY_PROCESSED';

    END IF;

    -- 6. Check expiration timestamp
    IF v_invitation.expires_at <= clock_timestamp() THEN

        RAISE EXCEPTION 'INVITATION_EXPIRED';

    END IF;

    -- 7. Revoke invitation
    UPDATE group_service.group_invitations
    SET
        status = 'REVOKED',
        responded_at = clock_timestamp()
    WHERE id = p_invitation_id
    RETURNING * INTO v_invitation;

    -- 8. Return successful response
    RETURN jsonb_build_object(
        'invitation_id', v_invitation.id,
        'group_id', v_invitation.group_id,
        'invitation_status', v_invitation.status,
        'responded_at', v_invitation.responded_at
    );

END;
$$;

-- 9. Restrict function execution
REVOKE ALL ON FUNCTION
group_service.revoke_invitation(
    UUID, UUID
)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
group_service.revoke_invitation(
    UUID, UUID
)
TO service_role;

COMMIT;