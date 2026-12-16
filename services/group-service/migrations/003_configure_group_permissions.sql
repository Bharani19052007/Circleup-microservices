
BEGIN;

-- Remove direct client access to the schema
REVOKE ALL ON SCHEMA group_service
FROM PUBLIC, anon, authenticated;

-- Allow trusted backend to access the schema
GRANT USAGE ON SCHEMA group_service
TO service_role;

-- Remove direct client access to tables
REVOKE ALL ON ALL TABLES IN SCHEMA group_service
FROM PUBLIC, anon, authenticated;

-- Allow backend CRUD operations
GRANT SELECT, INSERT, UPDATE, DELETE
ON ALL TABLES IN SCHEMA group_service
TO service_role;

-- Remove public function access
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA group_service
FROM PUBLIC, anon, authenticated;

-- Allow backend to execute create_group()
GRANT EXECUTE ON FUNCTION
group_service.create_group(TEXT, TEXT, UUID)
TO service_role;

COMMIT;
