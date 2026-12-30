-- Phase 12.1.1 (CU-78): Additive Expense schema support for verified Payment Service
-- settlement confirmation & immutable refund compensating entries.
-- LOCAL MIGRATION ONLY — DO NOT APPLY TO SHARED SUPABASE WITHOUT DB-OWNER APPROVAL.

BEGIN;

ALTER TABLE expense_service.expense_settlements
    ADD COLUMN IF NOT EXISTS external_payment_tx_id UUID NULL,
    ADD COLUMN IF NOT EXISTS external_provider_tx_id TEXT NULL CHECK (
        external_provider_tx_id IS NULL OR CHAR_LENGTH(TRIM(external_provider_tx_id)) BETWEEN 4 AND 128
    ),
    ADD COLUMN IF NOT EXISTS payment_source TEXT NOT NULL DEFAULT 'manual' CHECK (
        payment_source IN ('manual', 'simulated_sandbox', 'verified_provider')
    ),
    ADD COLUMN IF NOT EXISTS sandbox_mode BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE expense_service.expense_settlements
    DROP CONSTRAINT IF EXISTS expense_settlements_method_check,
    ADD CONSTRAINT expense_settlements_method_check CHECK (
        method IN ('manual', 'cash', 'upi_manual', 'bank_transfer_manual', 'sandbox_payment', 'verified_provider_payment')
    );

ALTER TABLE expense_service.expense_settlements
    DROP CONSTRAINT IF EXISTS expense_settlements_source_consistency,
    ADD CONSTRAINT expense_settlements_source_consistency CHECK (
        (payment_source = 'manual' AND sandbox_mode = FALSE AND external_payment_tx_id IS NULL)
        OR (payment_source = 'simulated_sandbox' AND sandbox_mode = TRUE AND external_payment_tx_id IS NOT NULL)
        OR (payment_source = 'verified_provider' AND sandbox_mode = FALSE AND external_payment_tx_id IS NOT NULL AND external_provider_tx_id IS NOT NULL)
    );

CREATE UNIQUE INDEX IF NOT EXISTS uq_settlements_external_payment_tx
    ON expense_service.expense_settlements (external_payment_tx_id)
    WHERE external_payment_tx_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_settlements_external_provider_tx
    ON expense_service.expense_settlements (external_provider_tx_id)
    WHERE external_provider_tx_id IS NOT NULL;

-- Append-only compensating entries for refunded payment-backed settlements (never deletes confirmed settlements).
CREATE TABLE IF NOT EXISTS expense_service.payment_refund_compensations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    refund_id UUID NOT NULL UNIQUE,
    payment_transaction_id UUID NOT NULL,
    group_id UUID NOT NULL,
    expense_settlement_id UUID NOT NULL REFERENCES expense_service.expense_settlements (id),
    amount_minor BIGINT NOT NULL CHECK (amount_minor > 0 AND amount_minor <= 99999999999),
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    provider TEXT NOT NULL CHECK (CHAR_LENGTH(TRIM(provider)) BETWEEN 2 AND 64),
    provider_refund_id TEXT NOT NULL UNIQUE CHECK (CHAR_LENGTH(TRIM(provider_refund_id)) BETWEEN 4 AND 128),
    reason TEXT NULL CHECK (reason IS NULL OR CHAR_LENGTH(reason) <= 300),
    sandbox_mode BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_refund_comp_settlement
    ON expense_service.payment_refund_compensations (expense_settlement_id);

DROP TRIGGER IF EXISTS trg_refund_compensations_immutable ON expense_service.payment_refund_compensations;
CREATE TRIGGER trg_refund_compensations_immutable
    BEFORE UPDATE OR DELETE ON expense_service.payment_refund_compensations
    FOR EACH ROW
    EXECUTE FUNCTION expense_service.block_audit_log_mutation();

ALTER TABLE expense_service.payment_refund_compensations ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_service.payment_refund_compensations FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS refund_compensations_scope ON expense_service.payment_refund_compensations;
CREATE POLICY refund_compensations_scope ON expense_service.payment_refund_compensations
    FOR SELECT TO expense_app
    USING (
        expense_service.is_service_scope()
        OR (group_id = expense_service.current_group_id() AND expense_service.current_user_id() IS NOT NULL)
    );

DROP POLICY IF EXISTS refund_compensations_service_insert ON expense_service.payment_refund_compensations;
CREATE POLICY refund_compensations_service_insert ON expense_service.payment_refund_compensations
    FOR INSERT TO expense_app
    WITH CHECK (expense_service.is_service_scope());

GRANT SELECT, INSERT ON expense_service.payment_refund_compensations TO expense_app;

-- Extend audit actions and outbox event types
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
            'settlement_cancelled',
            'settlement_payment_confirmed',
            'settlement_refund_compensated'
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
            'settlement.cancelled',
            'settlement.payment_confirmed',
            'settlement.refund_compensated'
        )
    );

INSERT INTO expense_service.schema_migrations (version)
VALUES ('005_payment_settlement_integration')
ON CONFLICT (version) DO NOTHING;

COMMIT;
