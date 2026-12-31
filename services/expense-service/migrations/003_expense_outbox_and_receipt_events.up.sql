BEGIN;
ALTER TABLE expense_service.expense_receipts
    ADD COLUMN IF NOT EXISTS removed_at timestamptz,
    ADD COLUMN IF NOT EXISTS removed_by uuid;
ALTER TABLE expense_service.expense_receipts
    DROP CONSTRAINT IF EXISTS expense_receipt_removal_pair,
    ADD CONSTRAINT expense_receipt_removal_pair CHECK ((removed_by IS NULL) = (removed_at IS NULL));
GRANT UPDATE(removed_at, removed_by) ON expense_service.expense_receipts TO expense_app;
-- Writers can enqueue only the business event. Dispatch state belongs to the worker.
REVOKE INSERT, UPDATE ON expense_service.expense_event_outbox FROM expense_app;
GRANT INSERT(group_id, event_type, payload) ON expense_service.expense_event_outbox TO expense_app;
DROP POLICY IF EXISTS expense_dispatch_only ON expense_service.expense_event_outbox;
CREATE POLICY expense_dispatch_only ON expense_service.expense_event_outbox AS RESTRICTIVE
    FOR UPDATE TO expense_app USING (expense_service.is_service_scope())
    WITH CHECK (expense_service.is_service_scope());
GRANT UPDATE(status, attempts, next_attempt_at, lease_token, lease_expires_at, last_error, delivered_at)
    ON expense_service.expense_event_outbox TO expense_app;
ALTER TABLE expense_service.expense_audit_logs
    DROP CONSTRAINT IF EXISTS expense_audit_logs_action_check,
    ADD CONSTRAINT expense_audit_logs_action_check CHECK (
        action IN (
            'created',
            'updated',
            'voided',
            'receipt_attached',
            'receipt_removed',
            'settlement_recorded',
            'settlement_confirmed',
            'settlement_cancelled'
        )
    );
ALTER TABLE expense_service.expense_event_outbox
    DROP CONSTRAINT IF EXISTS expense_event_outbox_event_type_check,
    ADD CONSTRAINT expense_event_outbox_event_type_check CHECK (
        event_type IN (
            'expense.created',
            'expense.updated',
            'expense.voided',
            'expense.receipt_attached',
            'expense.receipt_removed',
            'settlement.recorded',
            'settlement.confirmed',
            'settlement.cancelled'
        )
    );
INSERT INTO expense_service.schema_migrations(version)
VALUES ('003_expense_outbox_and_receipt_events') ON CONFLICT DO NOTHING;
COMMIT;
