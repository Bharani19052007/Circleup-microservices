-- Phase 12.1.1 (CU-78): Durable Payment-to-Expense reconciliation queue.
-- Enqueued atomically inside the same transaction as payment capture / refund.
-- LOCAL MIGRATION ONLY — DO NOT APPLY TO SHARED SUPABASE WITHOUT DB-OWNER APPROVAL.

BEGIN;

CREATE TABLE IF NOT EXISTS payment_service.payment_reconciliation_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id UUID NOT NULL,
    job_type TEXT NOT NULL CHECK (job_type IN ('confirm_settlement', 'refund_compensation')),
    payment_transaction_id UUID NOT NULL REFERENCES payment_service.payment_transactions (id),
    refund_id UUID NULL REFERENCES payment_service.payment_refunds (id),
    expense_settlement_id UUID NULL,
    payload JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'leased', 'completed', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    lease_token UUID NULL,
    lease_expires_at TIMESTAMPTZ NULL,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_error TEXT NULL CHECK (last_error IS NULL OR char_length(last_error) <= 120),
    completed_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_recon_refund_pair CHECK (
        (job_type = 'confirm_settlement' AND refund_id IS NULL)
        OR (job_type = 'refund_compensation' AND refund_id IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_recon_job_confirm
    ON payment_service.payment_reconciliation_jobs (payment_transaction_id)
    WHERE job_type = 'confirm_settlement';

CREATE UNIQUE INDEX IF NOT EXISTS uq_recon_job_refund
    ON payment_service.payment_reconciliation_jobs (refund_id)
    WHERE job_type = 'refund_compensation';

CREATE INDEX IF NOT EXISTS idx_recon_jobs_due
    ON payment_service.payment_reconciliation_jobs (status, next_attempt_at, created_at)
    WHERE status IN ('pending', 'leased');

ALTER TABLE payment_service.payment_reconciliation_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_service.payment_reconciliation_jobs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS recon_jobs_service ON payment_service.payment_reconciliation_jobs;
DROP POLICY IF EXISTS recon_jobs_insert_scope ON payment_service.payment_reconciliation_jobs;
DROP POLICY IF EXISTS recon_jobs_service_rw ON payment_service.payment_reconciliation_jobs;
DROP POLICY IF EXISTS recon_jobs_service_update ON payment_service.payment_reconciliation_jobs;

CREATE POLICY recon_jobs_insert_scope ON payment_service.payment_reconciliation_jobs
    FOR INSERT TO payment_app
    WITH CHECK (
        payment_service.is_service_scope()
        OR (group_id = payment_service.current_group_id() AND payment_service.current_user_id() IS NOT NULL)
    );

CREATE POLICY recon_jobs_service_rw ON payment_service.payment_reconciliation_jobs
    FOR SELECT TO payment_app
    USING (payment_service.is_service_scope());

CREATE POLICY recon_jobs_service_update ON payment_service.payment_reconciliation_jobs
    FOR UPDATE TO payment_app
    USING (payment_service.is_service_scope())
    WITH CHECK (payment_service.is_service_scope());

REVOKE ALL ON payment_service.payment_reconciliation_jobs FROM PUBLIC;
GRANT SELECT, INSERT ON payment_service.payment_reconciliation_jobs TO payment_app;
GRANT UPDATE (status, attempts, lease_token, lease_expires_at, next_attempt_at, last_error, completed_at)
    ON payment_service.payment_reconciliation_jobs TO payment_app;

INSERT INTO payment_service.schema_migrations (version)
VALUES ('003_payment_reconciliation_queue')
ON CONFLICT (version) DO NOTHING;

COMMIT;
