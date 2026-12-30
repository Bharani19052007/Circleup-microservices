-- PROPOSED ONLY — DO NOT APPLY TO SHARED SUPABASE WITHOUT SEPARATE DB-OWNER APPROVAL.
-- Defense-in-depth hardening for Phase 11.1.3 Gate 3 review:
-- Revoke PostgreSQL's default PUBLIC EXECUTE privilege on the five functions
-- in schema expense_service while preserving EXECUTE for expense_app (and owner postgres).
--
-- Note: Schema tables already have USAGE=false and SELECT=false for anon,
-- authenticated, and service_role, and forced RLS is enabled on all 8 tenant tables.
-- Rehearse in disposable PostgreSQL 17 before applying to shared Supabase.
--
-- Rollback (restores PostgreSQL default PUBLIC EXECUTE on these 5 functions):
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   GRANT EXECUTE ON FUNCTION
--       expense_service.current_group_id(),
--       expense_service.current_user_id(),
--       expense_service.is_service_scope(),
--       expense_service.verify_expense_split_total(),
--       expense_service.block_audit_log_mutation()
--   TO PUBLIC;
--   DELETE FROM expense_service.schema_migrations
--   WHERE version = '004_proposed_revoke_public_fn_execute';
--   COMMIT;

BEGIN;
SET LOCAL lock_timeout = '5s';

REVOKE EXECUTE ON FUNCTION
    expense_service.current_group_id(),
    expense_service.current_user_id(),
    expense_service.is_service_scope(),
    expense_service.verify_expense_split_total(),
    expense_service.block_audit_log_mutation()
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    expense_service.current_group_id(),
    expense_service.current_user_id(),
    expense_service.is_service_scope(),
    expense_service.verify_expense_split_total(),
    expense_service.block_audit_log_mutation()
TO expense_app;

INSERT INTO expense_service.schema_migrations (version)
VALUES ('004_proposed_revoke_public_fn_execute')
ON CONFLICT (version) DO NOTHING;

COMMIT;
