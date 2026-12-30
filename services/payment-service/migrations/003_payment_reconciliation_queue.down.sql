-- Rollback ONLY for disposable/empty environments.
BEGIN;
DROP POLICY IF EXISTS recon_jobs_service_update ON payment_service.payment_reconciliation_jobs;
DROP POLICY IF EXISTS recon_jobs_service_rw ON payment_service.payment_reconciliation_jobs;
DROP POLICY IF EXISTS recon_jobs_insert_scope ON payment_service.payment_reconciliation_jobs;
DROP POLICY IF EXISTS recon_jobs_service ON payment_service.payment_reconciliation_jobs;
DROP TABLE IF EXISTS payment_service.payment_reconciliation_jobs;
DELETE FROM payment_service.schema_migrations WHERE version = '003_payment_reconciliation_queue';
COMMIT;
