BEGIN;
-- Only trusted database administrators manage this allowlist. No automatic owner access.
CREATE TABLE IF NOT EXISTS group_service.storage_admins (
    user_id uuid PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS group_service.storage_limits (
    group_id uuid PRIMARY KEY REFERENCES group_service.groups(id) ON DELETE CASCADE,
    limit_bytes bigint NOT NULL CHECK (limit_bytes BETWEEN 0 AND 9007199254740991),
    updated_by uuid NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE group_service.storage_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_service.storage_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON group_service.storage_admins,group_service.storage_limits FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON group_service.storage_admins TO service_role;
GRANT SELECT,INSERT,UPDATE ON group_service.storage_limits TO service_role;

CREATE OR REPLACE FUNCTION group_service.get_group_storage(p_group_id uuid,p_actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
    quota bigint;
    usage_bytes bigint;
BEGIN
    IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;
    IF NOT EXISTS (
        SELECT 1 FROM group_service.groups g WHERE g.id = p_group_id AND (
            EXISTS (SELECT 1 FROM group_service.group_members m WHERE m.group_id = g.id AND m.user_id = p_actor_id)
            OR EXISTS (SELECT 1 FROM group_service.storage_admins a WHERE a.user_id = p_actor_id)
        )
    ) THEN RAISE EXCEPTION 'GROUP_NOT_FOUND'; END IF;

    SELECT limit_bytes INTO quota FROM group_service.storage_limits WHERE group_id = p_group_id;

    -- Optional Media integration. One row per group, including explicit zero for empty groups.
    IF to_regclass('group_service.media_usage_by_group') IS NOT NULL THEN
        EXECUTE 'SELECT (SELECT used_bytes FROM group_service.media_usage_by_group WHERE group_id = $1)'
            INTO STRICT usage_bytes USING p_group_id;
    END IF;
    IF usage_bytes < 0 OR usage_bytes > 9007199254740991 THEN RAISE EXCEPTION 'INVALID_MEDIA_USAGE'; END IF;
    RETURN jsonb_build_object(
        'group_id',p_group_id,'limit_bytes',quota,'used_bytes',usage_bytes,
        'available_bytes',CASE WHEN quota IS NOT NULL AND usage_bytes IS NOT NULL THEN greatest(0,quota-usage_bytes) END,
        'over_limit',usage_bytes > quota,
        'usage_available',usage_bytes IS NOT NULL
    );
END;
$$;

CREATE OR REPLACE FUNCTION group_service.set_group_storage_limit(
    p_group_id uuid,p_actor_id uuid,p_limit_bytes bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
    IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;
    IF NOT EXISTS (SELECT 1 FROM group_service.storage_admins WHERE user_id = p_actor_id)
        THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
    IF p_limit_bytes IS NULL OR p_limit_bytes NOT BETWEEN 0 AND 9007199254740991
        THEN RAISE EXCEPTION 'INVALID_LIMIT'; END IF;
    PERFORM 1 FROM group_service.groups WHERE id = p_group_id FOR KEY SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'GROUP_NOT_FOUND'; END IF;
    INSERT INTO group_service.storage_limits(group_id,limit_bytes,updated_by)
    VALUES(p_group_id,p_limit_bytes,p_actor_id)
    ON CONFLICT (group_id) DO UPDATE SET limit_bytes=excluded.limit_bytes,
        updated_by=excluded.updated_by, updated_at=clock_timestamp();
    RETURN jsonb_build_object('group_id',p_group_id,'limit_bytes',p_limit_bytes);
END;
$$;
REVOKE ALL ON FUNCTION group_service.get_group_storage(uuid,uuid),group_service.set_group_storage_limit(uuid,uuid,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION group_service.get_group_storage(uuid,uuid),group_service.set_group_storage_limit(uuid,uuid,bigint) TO service_role;
COMMIT;
