BEGIN;
CREATE OR REPLACE FUNCTION group_service.transfer_group_ownership(
    p_group_id uuid, p_actor_id uuid, p_new_owner_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
    old_owner uuid;
BEGIN
    IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;
    IF p_group_id IS NULL OR p_new_owner_id IS NULL THEN RAISE EXCEPTION 'INVALID_REQUEST'; END IF;

    -- Lock the group first, as in the leave and remove functions.
    SELECT owner_id INTO old_owner FROM group_service.groups
    WHERE id = p_group_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'GROUP_NOT_FOUND'; END IF;
    IF old_owner IS DISTINCT FROM p_actor_id THEN RAISE EXCEPTION 'GROUP_OWNER_REQUIRED'; END IF;
    IF old_owner = p_new_owner_id THEN RAISE EXCEPTION 'ALREADY_OWNER'; END IF;

    PERFORM 1 FROM group_service.group_members
    WHERE group_id = p_group_id AND user_id = p_new_owner_id AND role = 'MEMBER'
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_REQUIRED'; END IF;

    -- Demote first to respect idx_one_owner_per_group. Exceptions roll back all changes.
    UPDATE group_service.group_members SET role = 'MEMBER'
    WHERE group_id = p_group_id AND user_id = old_owner AND role = 'OWNER';
    IF NOT FOUND THEN RAISE EXCEPTION 'OWNER_STATE_CONFLICT'; END IF;

    UPDATE group_service.group_members SET role = 'OWNER'
    WHERE group_id = p_group_id AND user_id = p_new_owner_id AND role = 'MEMBER';
    IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_REQUIRED'; END IF;

    UPDATE group_service.groups SET owner_id = p_new_owner_id, updated_at = clock_timestamp()
    WHERE id = p_group_id AND owner_id = old_owner;
    IF NOT FOUND THEN RAISE EXCEPTION 'OWNER_STATE_CONFLICT'; END IF;
    RETURN jsonb_build_object('group_id',p_group_id,'previous_owner_id',old_owner,'owner_id',p_new_owner_id);
END;
$$;
REVOKE ALL ON FUNCTION group_service.transfer_group_ownership(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION group_service.transfer_group_ownership(uuid,uuid,uuid) TO service_role;
COMMIT;
