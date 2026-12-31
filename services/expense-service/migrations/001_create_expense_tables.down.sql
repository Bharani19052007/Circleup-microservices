BEGIN;

DROP TABLE IF EXISTS expense_service.expense_event_outbox;
DROP TABLE IF EXISTS expense_service.expense_audit_logs;
DROP TABLE IF EXISTS expense_service.expense_receipts;
DROP TABLE IF EXISTS expense_service.expense_settlements;
DROP TABLE IF EXISTS expense_service.expense_participants;
DROP TABLE IF EXISTS expense_service.expenses;

DELETE FROM expense_service.schema_migrations
WHERE version = '001_create_expense_tables';

COMMIT;
