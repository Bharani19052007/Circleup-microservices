
BEGIN;

CREATE OR REPLACE FUNCTION group_service.create_group(
    p_name TEXT,
    p_description TEXT,
    p_owner_id UUID
)
RETURNS group_service.groups
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''

AS $$

DECLARE
    new_group group_service.groups;

BEGIN

    INSERT INTO group_service.groups (
        name,
        description,
        owner_id
    )
    VALUES (
        p_name,
        p_description,
        p_owner_id
    )
    RETURNING * INTO new_group;

    INSERT INTO group_service.group_members (
        group_id,
        user_id,
        role
    )
    VALUES (
        new_group.id,
        p_owner_id,
        'OWNER'
    );

    RETURN new_group;

END;

$$;

REVOKE ALL ON FUNCTION
group_service.create_group(TEXT, TEXT, UUID)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
group_service.create_group(TEXT, TEXT, UUID)
TO service_role;

COMMIT;
