BEGIN;

CREATE OR REPLACE FUNCTION group_service.accept_invitation(
    p_invitation_id UUID,
    p_user_id UUID,
    p_verified_email TEXT,
    p_verified_phone TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_invitation group_service.group_invitations;
    v_membership group_service.group_members;
BEGIN
    -- 1. Validate authenticated user
    IF p_user_id IS NULL THEN
        RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
    END IF;

    -- 2. Find and lock the invitation
    SELECT *
    INTO v_invitation
    FROM group_service.group_invitations
    WHERE id = p_invitation_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'INVITATION_NOT_FOUND';
    END IF;

    -- 3. Verify recipient identity
    IF v_invitation.invite_type = 'EMAIL' THEN
        IF p_verified_email IS NULL
           OR v_invitation.recipient IS DISTINCT FROM p_verified_email THEN
            RAISE EXCEPTION 'INVITATION_NOT_FOUND';
        END IF;
    ELSIF v_invitation.invite_type = 'PHONE' THEN
        IF p_verified_phone IS NULL
           OR v_invitation.recipient IS DISTINCT FROM p_verified_phone THEN
            RAISE EXCEPTION 'INVITATION_NOT_FOUND';
        END IF;
    ELSE
        -- LINK invitations use a separate endpoint
        RAISE EXCEPTION 'INVITATION_NOT_FOUND';
    END IF;

    -- 4. Check invitation status
    IF v_invitation.status = 'EXPIRED' THEN
        RAISE EXCEPTION 'INVITATION_EXPIRED';
    END IF;

    IF v_invitation.status <> 'PENDING' THEN
        RAISE EXCEPTION 'INVITATION_ALREADY_PROCESSED';
    END IF;

    -- 5. Check invitation expiration
    IF v_invitation.expires_at <= clock_timestamp() THEN
        RAISE EXCEPTION 'INVITATION_EXPIRED';
    END IF;

    -- 6. Check existing membership
    IF EXISTS (
        SELECT 1 FROM group_service.group_members
        WHERE group_id = v_invitation.group_id AND user_id = p_user_id
    ) THEN
        RAISE EXCEPTION 'ALREADY_GROUP_MEMBER';
    END IF;

    -- 7. Insert new group member
    INSERT INTO group_service.group_members (group_id, user_id, role)
    VALUES (v_invitation.group_id, p_user_id, 'MEMBER')
    ON CONFLICT (group_id, user_id) DO NOTHING
    RETURNING * INTO v_membership;

    -- Handle concurrent membership insertion
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ALREADY_GROUP_MEMBER';
    END IF;

    -- 8. Update invitation status
    UPDATE group_service.group_invitations
    SET status = 'ACCEPTED', responded_at = clock_timestamp()
    WHERE id = p_invitation_id;

    -- 9. Return successful result
    RETURN jsonb_build_object(
        'invitation_id', p_invitation_id,
        'invitation_status', 'ACCEPTED',
        'group_id', v_membership.group_id,
        'membership_id', v_membership.id,
        'user_id', v_membership.user_id,
        'role', v_membership.role,
        'joined_at', v_membership.joined_at
    );
END;
$$;

-- 10. Restrict function execution
REVOKE ALL ON FUNCTION group_service.accept_invitation(UUID, UUID, TEXT, TEXT)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION group_service.accept_invitation(UUID, UUID, TEXT, TEXT)
TO service_role;

COMMIT;
