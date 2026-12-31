-- Rollback ONLY for disposable/empty environments.
BEGIN;
DROP POLICY IF EXISTS refund_compensations_service_insert ON expense_service.payment_refund_compensations;
DROP POLICY IF EXISTS refund_compensations_scope ON expense_service.payment_refund_compensations;
DROP TRIGGER IF EXISTS trg_refund_compensations_immutable ON expense_service.payment_refund_compensations;
DROP TABLE IF EXISTS expense_service.payment_refund_compensations;
DROP INDEX IF EXISTS expense_service.uq_settlements_external_provider_tx;
DROP INDEX IF EXISTS expense_service.uq_settlements_external_payment_tx;
ALTER TABLE expense_service.expense_settlements
    DROP CONSTRAINT IF EXISTS expense_settlements_source_consistency,
    DROP CONSTRAINT IF EXISTS expense_settlements_method_check,
    ADD CONSTRAINT expense_settlements_method_check CHECK (
        method IN ('manual', 'cash', 'upi_manual', 'bank_transfer_manual')
    ),
    DROP COLUMN IF EXISTS sandbox_mode,
    DROP COLUMN IF EXISTS payment_source,
    DROP COLUMN IF EXISTS external_provider_tx_id,
    DROP COLUMN IF EXISTS external_payment_tx_id;
DELETE FROM expense_service.schema_migrations WHERE version = '005_payment_settlement_integration';
COMMIT;
