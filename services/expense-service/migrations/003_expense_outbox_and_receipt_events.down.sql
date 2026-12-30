BEGIN;
-- Rehearsal only. Do not discard historical removal events.
DO $$ BEGIN
    IF EXISTS (SELECT FROM expense_service.expense_receipts WHERE removed_at IS NOT NULL)
    THEN RAISE EXCEPTION 'Receipt history exists'; END IF;
END $$;
ALTER TABLE expense_service.expense_receipts DROP COLUMN removed_at, DROP COLUMN removed_by;
DROP POLICY expense_dispatch_only ON expense_service.expense_event_outbox;
REVOKE INSERT(group_id, event_type, payload),
    UPDATE(status, attempts, next_attempt_at, lease_token, lease_expires_at, last_error, delivered_at)
    ON expense_service.expense_event_outbox FROM expense_app;
GRANT INSERT, UPDATE ON expense_service.expense_event_outbox TO expense_app;
ALTER TABLE expense_service.expense_audit_logs
    DROP CONSTRAINT IF EXISTS expense_audit_logs_action_check,
    ADD CONSTRAINT expense_audit_logs_action_check CHECK (
        action IN (
            'created',
            'updated',
            'voided',
            'receipt_attached',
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
            'settlement.recorded',
            'settlement.confirmed',
            'settlement.cancelled'
        )
    );
DELETE FROM expense_service.schema_migrations WHERE version='003_expense_outbox_and_receipt_events';
COMMIT;
