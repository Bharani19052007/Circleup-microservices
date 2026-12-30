BEGIN;

DROP POLICY IF EXISTS expense_lifecycle_events_service ON expense_service.account_lifecycle_events;
DROP POLICY IF EXISTS expense_lifecycle_state_service ON expense_service.account_lifecycle_state;
DROP POLICY IF EXISTS expense_outbox_rw ON expense_service.expense_event_outbox;
DROP POLICY IF EXISTS expense_audit_logs_insert ON expense_service.expense_audit_logs;
DROP POLICY IF EXISTS expense_audit_logs_select_insert ON expense_service.expense_audit_logs;
DROP POLICY IF EXISTS expense_receipts_group_scope ON expense_service.expense_receipts;
DROP POLICY IF EXISTS expense_settlements_group_scope ON expense_service.expense_settlements;
DROP POLICY IF EXISTS expense_participants_group_scope ON expense_service.expense_participants;
DROP POLICY IF EXISTS expenses_group_scope ON expense_service.expenses;

ALTER TABLE expense_service.account_lifecycle_events NO FORCE ROW LEVEL SECURITY;
ALTER TABLE expense_service.account_lifecycle_events DISABLE ROW LEVEL SECURITY;
ALTER TABLE expense_service.account_lifecycle_state NO FORCE ROW LEVEL SECURITY;
ALTER TABLE expense_service.account_lifecycle_state DISABLE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expense_event_outbox NO FORCE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expense_event_outbox DISABLE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expense_audit_logs NO FORCE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expense_audit_logs DISABLE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expense_receipts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expense_receipts DISABLE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expense_settlements NO FORCE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expense_settlements DISABLE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expense_participants NO FORCE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expense_participants DISABLE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expenses NO FORCE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expenses DISABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_expense_participants_verify_split ON expense_service.expense_participants;
DROP TRIGGER IF EXISTS trg_expenses_verify_split ON expense_service.expenses;
DROP TRIGGER IF EXISTS trg_expense_audit_logs_immutable ON expense_service.expense_audit_logs;

DROP FUNCTION IF EXISTS expense_service.verify_expense_split_total();
DROP FUNCTION IF EXISTS expense_service.block_audit_log_mutation();
DROP FUNCTION IF EXISTS expense_service.is_service_scope();
DROP FUNCTION IF EXISTS expense_service.current_user_id();
DROP FUNCTION IF EXISTS expense_service.current_group_id();

DROP TABLE IF EXISTS expense_service.account_lifecycle_events;
DROP TABLE IF EXISTS expense_service.account_lifecycle_state;

DELETE FROM expense_service.schema_migrations
WHERE version = '002_expense_rls_and_transactions';

COMMIT;
