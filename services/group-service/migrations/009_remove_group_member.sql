-- CircleUp Group Service | 009
-- Run this whole file to install the function. Installation removes no members.
-- The backend supplies p_actor_id from the verified session (req.user.id).
BEGIN;

CREATE OR REPLACE FUNCTION group_service.remove_group_member(
    p_group_id uuid,
    p_actor_id uuid,
    p_target_user_id uuid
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
    IF p_actor_id IS NULL THEN
        RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
    END IF;
    IF p_group_id IS NULL OR p_target_user_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_REQUEST';
    END IF;

    -- Keep ownership stable until this transaction finishes.
    SELECT g.owner_id INTO v_owner_id
    FROM group_service.groups AS g
    WHERE g.id = p_group_id
    FOR NO KEY UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'GROUP_NOT_FOUND';
    END IF;
    IF v_owner_id IS DISTINCT FROM p_actor_id THEN
        RAISE EXCEPTION 'GROUP_OWNER_REQUIRED';
    END IF;
    IF p_target_user_id = v_owner_id THEN
        RAISE EXCEPTION 'OWNER_CANNOT_REMOVE_SELF';
    END IF;

    -- Match the target by user ID within this group. Protect OWNER rows.
    DELETE FROM group_service.group_members AS gm
    WHERE gm.group_id = p_group_id
      AND gm.user_id = p_target_user_id
      AND gm.role = 'MEMBER'
    RETURNING gm.id INTO v_membership_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'GROUP_MEMBER_NOT_FOUND';
    END IF;

    RETURN jsonb_build_object(
        'group_id', p_group_id,
        'removed_user_id', p_target_user_id,
        'membership_id', v_membership_id,
        'removed_by', p_actor_id,
        'removed_at', clock_timestamp()
    );
END;
$$;

-- Only the trusted backend should supply the actor ID through Supabase RPC.
REVOKE ALL ON FUNCTION group_service.remove_group_member(uuid, uuid, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION group_service.remove_group_member(uuid, uuid, uuid)
    TO service_role;

COMMIT;
