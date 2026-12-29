-- Catalog only, for later review by the database owner. No shared execution.
BEGIN TRANSACTION READ ONLY;
SELECT current_setting('server_version') AS server_version,
       to_regprocedure('gen_random_uuid()') IS NOT NULL AS uuid_generator,
       to_regclass('group_service.call_sessions') IS NULL AS sessions_name_free,
       to_regclass('group_service.call_participants') IS NULL AS participants_name_free,
       to_regclass('group_service.one_open_call') IS NULL AS index_name_free,
       to_regprocedure('group_service.call_allowed(uuid,uuid,text,uuid)') IS NULL AS policy_name_free,
       to_regprocedure('group_service.guard_call_state()') IS NULL AS state_guard_name_free,
       to_regprocedure('group_service.guard_call_admission()') IS NULL AS admission_guard_name_free;
WITH expected(relation, attribute, expected_type) AS (
    VALUES ('groups','id','uuid'), ('group_members','id','uuid'),
        ('group_members','user_id','uuid'), ('group_members','group_id','uuid'),
        ('group_members','role','character varying'), ('group_features','group_id','uuid'),
        ('group_features','feature','text'), ('group_features','enabled','boolean')
)
SELECT e.*, c.data_type AS actual_type, c.is_nullable
FROM expected e LEFT JOIN information_schema.columns c
    ON c.table_schema='group_service' AND c.table_name=e.relation AND c.column_name=e.attribute
ORDER BY 1,2;
SELECT c.relname, c.relrowsecurity, i.indisprimary, pg_get_indexdef(i.indexrelid) AS unique_index
FROM pg_class c JOIN pg_index i ON i.indrelid=c.oid AND i.indisunique
WHERE c.relnamespace=to_regnamespace('group_service')
    AND c.relname IN ('groups','group_members','group_features');
SELECT r.rolname, r.rolbypassrls, has_schema_privilege(r.oid,n.oid,'USAGE') AS schema_usage,
    c.relname, has_table_privilege(r.oid,c.oid,'SELECT') AS can_read
FROM pg_roles r CROSS JOIN pg_namespace n JOIN pg_class c ON c.relnamespace=n.oid
WHERE n.nspname='group_service' AND c.relname IN ('groups','group_members','group_features')
    AND r.rolname IN ('anon','authenticated','service_role');
-- NULL means this session cannot attest the API server configuration.
SELECT to_regnamespace('group_service') IS NOT NULL AS schema_present,
       EXISTS (SELECT FROM pg_language WHERE lanname='plpgsql') AS trigger_language,
       'group_service' = ANY(regexp_split_to_array(
           current_setting('pgrst.db_schemas', true), '\s*,\s*')) AS session_exposure_hint;
SELECT c.relname, c.relforcerowsecurity, k.conname, k.contype, k.convalidated,
       pg_get_constraintdef(k.oid) AS definition
FROM pg_class c LEFT JOIN pg_constraint k ON k.conrelid=c.oid
WHERE c.relnamespace=to_regnamespace('group_service')
  AND c.relname IN ('groups','group_members','group_features')
ORDER BY 1,3;
ROLLBACK;
