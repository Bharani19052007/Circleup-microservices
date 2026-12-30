-- Rollback ONLY for disposable/empty environments. Never run against populated financial history.
BEGIN;
DROP TABLE IF EXISTS payment_service.payment_event_outbox;
DROP TABLE IF EXISTS payment_service.payment_audit_logs;
DROP TABLE IF EXISTS payment_service.payment_refunds;
DROP TABLE IF EXISTS payment_service.payment_transactions;
DROP TABLE IF EXISTS payment_service.payment_webhook_events;
DROP TABLE IF EXISTS payment_service.payment_attempts;
DROP TABLE IF EXISTS payment_service.payment_requests;
DELETE FROM payment_service.schema_migrations WHERE version = '001_create_payment_tables';
COMMIT;
