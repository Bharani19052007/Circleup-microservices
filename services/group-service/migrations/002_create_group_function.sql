
CREATE OR REPLACE FUNCTION public.create_group(
    p_name TEXT,
    p_description TEXT,
    p_owner_id UUID
)
RETURNS public.groups
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    new_group public.groups;
BEGIN

    INSERT INTO public.groups (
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

    INSERT INTO public.group_members (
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
    public.create_group(TEXT, TEXT, UUID)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.create_group(TEXT, TEXT, UUID)
TO service_role;
