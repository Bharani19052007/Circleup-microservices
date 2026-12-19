-- CircleUp Group Service | 010
-- Install the function only. The backend supplies p_user_id from req.user.id.
BEGIN;

CREATE OR REPLACE FUNCTION group_service.leave_group(
    p_group_id uuid,
    p_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_owner_id uuid;
    v_membership_id uuid;
BEGIN
    IF p_user_id IS NULL THEN
        RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
    END IF;
    IF p_group_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_GROUP_ID';
    END IF;

    -- Keep ownership stable while checking and removing the membership.
    SELECT g.owner_id INTO v_owner_id
    FROM group_service.groups AS g
    WHERE g.id = p_group_id
    FOR NO KEY UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'GROUP_NOT_FOUND';
    END IF;
    IF v_owner_id = p_user_id THEN
        RAISE EXCEPTION 'OWNER_CANNOT_LEAVE';
    END IF;

    -- A member can leave only the selected group. Never delete an OWNER row.
    DELETE FROM group_service.group_members AS gm
    WHERE gm.group_id = p_group_id
      AND gm.user_id = p_user_id
      AND gm.role = 'MEMBER'
    RETURNING gm.id INTO v_membership_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'GROUP_MEMBER_NOT_FOUND';
    END IF;

    RETURN jsonb_build_object(
        'group_id', p_group_id,
        'user_id', p_user_id,
        'membership_id', v_membership_id,
        'left_at', clock_timestamp()
    );
END;
$$;

-- Only the backend should supply the verified identity through Supabase RPC.
REVOKE ALL ON FUNCTION group_service.leave_group(uuid, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION group_service.leave_group(uuid, uuid)
    TO service_role;

COMMIT;
