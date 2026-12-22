BEGIN;

-- ==========================================
-- 1. GROUP FEATURES TABLE
-- ==========================================

CREATE TABLE group_service.group_features (

    group_id UUID REFERENCES group_service.groups(id)
        ON DELETE CASCADE,

    feature TEXT CHECK (
        feature ~ '^[A-Z][A-Z0-9_]{0,63}$'
    ),

    enabled BOOLEAN NOT NULL DEFAULT FALSE,

    PRIMARY KEY (group_id, feature)
);


-- ==========================================
-- 2. GROUP RULES TABLE
-- ==========================================

CREATE TABLE group_service.group_rules (

    group_id UUID PRIMARY KEY
        REFERENCES group_service.groups(id)
        ON DELETE CASCADE,

    max_image_bytes BIGINT CHECK (
        max_image_bytes BETWEEN 1 AND 9007199254740991
    )
);


-- ==========================================
-- 3. ENABLE ROW LEVEL SECURITY
-- ==========================================

ALTER TABLE group_service.group_features
ENABLE ROW LEVEL SECURITY;

ALTER TABLE group_service.group_rules
ENABLE ROW LEVEL SECURITY;


-- ==========================================
-- 4. RESTRICT TABLE PERMISSIONS
-- ==========================================

REVOKE ALL ON
    group_service.group_features,
    group_service.group_rules
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON
    group_service.group_features,
    group_service.group_rules
TO service_role;


-- ==========================================
-- 5. CREATE GET GROUP RULES FUNCTION
-- ==========================================

CREATE FUNCTION group_service.get_group_rules(
    p_group_id UUID,
    p_actor_id UUID
)
RETURNS JSONB
LANGUAGE SQL
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$

    SELECT jsonb_build_object(

        'group_id', m.group_id,

        'limit_bytes', s.limit_bytes::TEXT,

        'max_image_bytes', r.max_image_bytes::TEXT,

        'features', COALESCE(
            (
                SELECT jsonb_object_agg(
                    f.feature,
                    f.enabled
                )
                FROM group_service.group_features f
                WHERE f.group_id = m.group_id
            ),
            '{}'::JSONB
        )
    )

    FROM group_service.group_members m

    LEFT JOIN group_service.group_rules r
        ON r.group_id = m.group_id

    LEFT JOIN group_service.storage_limits s
        ON s.group_id = m.group_id

    WHERE m.group_id = p_group_id
    AND m.user_id = p_actor_id;

$$;


-- ==========================================
-- 6. RESTRICT FUNCTION EXECUTION
-- ==========================================

REVOKE ALL ON FUNCTION
group_service.get_group_rules(UUID, UUID)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
group_service.get_group_rules(UUID, UUID)
TO service_role;

COMMIT;