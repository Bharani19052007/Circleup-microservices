-- CircleUp Group Service | Single-use links
-- Run the entire migration. Node passes the SHA-256 hex digest and verified user ID.
BEGIN;

CREATE OR REPLACE FUNCTION group_service.join_group_by_link(
    p_token_hash text,
    p_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_invitation group_service.group_invitations%ROWTYPE;
    v_membership group_service.group_members%ROWTYPE;
BEGIN
    IF p_user_id IS NULL THEN
        RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
    END IF;

    IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'INVITATION_NOT_FOUND';
    END IF;

    -- Serialize attempts to use this invitation, including simultaneous requests.
    SELECT i.* INTO v_invitation
    FROM group_service.group_invitations AS i
    WHERE i.invite_type = 'LINK' AND i.token_hash = p_token_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'INVITATION_NOT_FOUND';
    END IF;

    IF v_invitation.status = 'EXPIRED' THEN
        RAISE EXCEPTION 'INVITATION_EXPIRED';
    END IF;
    IF v_invitation.status <> 'PENDING' THEN
        RAISE EXCEPTION 'INVITATION_ALREADY_PROCESSED';
    END IF;
    IF v_invitation.expires_at <= clock_timestamp() THEN
        RAISE EXCEPTION 'INVITATION_EXPIRED';
    END IF;

    -- An existing member must not consume a pending invitation.
    INSERT INTO group_service.group_members (group_id, user_id, role)
    VALUES (v_invitation.group_id, p_user_id, 'MEMBER')
    ON CONFLICT (group_id, user_id) DO NOTHING
    RETURNING * INTO v_membership;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'ALREADY_GROUP_MEMBER';
    END IF;

    -- Recheck expiry after any wait for membership insertion.
    UPDATE group_service.group_invitations
    SET status = 'ACCEPTED', responded_at = clock_timestamp()
    WHERE id = v_invitation.id AND expires_at > clock_timestamp();

    IF NOT FOUND THEN
        RAISE EXCEPTION 'INVITATION_EXPIRED';
    END IF;

    RETURN jsonb_build_object(
        'invitation_id', v_invitation.id,
        'invitation_status', 'ACCEPTED',
        'group_id', v_membership.group_id,
        'membership_id', v_membership.id,
        'user_id', v_membership.user_id,
        'role', v_membership.role,
        'joined_at', v_membership.joined_at
    );
END;
$$;

-- Only the backend may supply p_user_id through the API.
REVOKE ALL ON FUNCTION group_service.join_group_by_link(text, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION group_service.join_group_by_link(text, uuid)
    TO service_role;

COMMIT;
