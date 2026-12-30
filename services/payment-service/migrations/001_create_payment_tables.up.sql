-- Phase 12.1 (CU-76): Payment Service core schema and tables.
-- LOCAL MIGRATION ONLY — DO NOT APPLY TO SHARED SUPABASE WITHOUT DB-OWNER APPROVAL.

BEGIN;

CREATE SCHEMA IF NOT EXISTS payment_service;

CREATE TABLE IF NOT EXISTS payment_service.schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 1. Payment requests (scoped to one group; integer minor units only)
CREATE TABLE IF NOT EXISTS payment_service.payment_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id UUID NOT NULL,
    payer_user_id UUID NOT NULL,
    recipient_user_id UUID NOT NULL,
    created_by UUID NOT NULL,
    expense_settlement_id UUID NULL,
    amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    description TEXT NOT NULL CHECK (char_length(trim(description)) BETWEEN 1 AND 200),
    notes TEXT NULL CHECK (notes IS NULL OR char_length(notes) <= 500),
    provider TEXT NOT NULL CHECK (provider IN ('mock_sandbox', 'razorpay_test')),
    sandbox_mode BOOLEAN NOT NULL DEFAULT TRUE CHECK (sandbox_mode = TRUE),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'processing', 'confirmed', 'failed', 'expired', 'cancelled', 'refunded')
    ),
    idempotency_key UUID NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    cancelled_by UUID NULL,
    cancel_reason TEXT NULL CHECK (cancel_reason IS NULL OR char_length(cancel_reason) <= 300),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_payment_request_parties CHECK (payer_user_id <> recipient_user_id),
    CONSTRAINT uq_payment_requests_id_group UNIQUE (id, group_id),
    CONSTRAINT uq_payment_requests_idempotency UNIQUE (group_id, created_by, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_payment_requests_group_created
    ON payment_service.payment_requests (group_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_requests_payer_status
    ON payment_service.payment_requests (payer_user_id, status);
CREATE INDEX IF NOT EXISTS idx_payment_requests_recipient_status
    ON payment_service.payment_requests (recipient_user_id, status);
CREATE INDEX IF NOT EXISTS idx_payment_requests_settlement
    ON payment_service.payment_requests (expense_settlement_id)
    WHERE expense_settlement_id IS NOT NULL;

-- 2. Payment attempts (checkout orders bound to a payment_request)
CREATE TABLE IF NOT EXISTS payment_service.payment_attempts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_request_id UUID NOT NULL,
    group_id UUID NOT NULL,
    payer_user_id UUID NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('mock_sandbox', 'razorpay_test')),
    provider_order_id TEXT NOT NULL UNIQUE CHECK (char_length(provider_order_id) BETWEEN 4 AND 128),
    client_attempt_id UUID NOT NULL,
    amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    checkout_mode TEXT NOT NULL DEFAULT 'sandbox' CHECK (checkout_mode IN ('sandbox', 'razorpay_test')),
    status TEXT NOT NULL DEFAULT 'created' CHECK (
        status IN ('created', 'pending', 'authorized', 'captured', 'failed', 'expired', 'cancelled')
    ),
    failure_code TEXT NULL CHECK (failure_code IS NULL OR char_length(failure_code) <= 64),
    failure_reason TEXT NULL CHECK (failure_reason IS NULL OR char_length(failure_reason) <= 300),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_payment_attempts_request
        FOREIGN KEY (payment_request_id, group_id)
        REFERENCES payment_service.payment_requests (id, group_id),
    CONSTRAINT uq_payment_attempts_id_group UNIQUE (id, group_id),
    CONSTRAINT uq_payment_attempts_idempotency UNIQUE (payment_request_id, client_attempt_id)
);

CREATE INDEX IF NOT EXISTS idx_payment_attempts_request
    ON payment_service.payment_attempts (payment_request_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_attempts_group_status
    ON payment_service.payment_attempts (group_id, status);

-- 3. Immutable webhook receipt & replay-protection log
CREATE TABLE IF NOT EXISTS payment_service.payment_webhook_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id UUID NULL,
    provider TEXT NOT NULL CHECK (provider IN ('mock_sandbox', 'razorpay_test')),
    provider_event_id TEXT NOT NULL CHECK (char_length(provider_event_id) BETWEEN 4 AND 128),
    event_type TEXT NOT NULL CHECK (char_length(event_type) BETWEEN 2 AND 80),
    provider_order_id TEXT NULL,
    provider_transaction_id TEXT NULL,
    payload_sha256 CHAR(64) NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
    signature_verified BOOLEAN NOT NULL CHECK (signature_verified = TRUE),
    processing_status TEXT NOT NULL CHECK (
        processing_status IN ('received', 'processed', 'ignored_duplicate', 'ignored_stale', 'rejected', 'failed')
    ),
    failure_reason TEXT NULL CHECK (failure_reason IS NULL OR char_length(failure_reason) <= 200),
    event_occurred_at TIMESTAMPTZ NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ NULL,
    CONSTRAINT uq_webhook_provider_event UNIQUE (provider, provider_event_id)
);

CREATE INDEX IF NOT EXISTS idx_webhook_events_order
    ON payment_service.payment_webhook_events (provider, provider_order_id)
    WHERE provider_order_id IS NOT NULL;

-- 4. Verified payment transactions (financial ledger; immutable core fields)
CREATE TABLE IF NOT EXISTS payment_service.payment_transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_request_id UUID NOT NULL,
    payment_attempt_id UUID NOT NULL,
    group_id UUID NOT NULL,
    payer_user_id UUID NOT NULL,
    recipient_user_id UUID NOT NULL,
    expense_settlement_id UUID NULL,
    provider TEXT NOT NULL CHECK (provider IN ('mock_sandbox', 'razorpay_test')),
    provider_order_id TEXT NOT NULL,
    provider_transaction_id TEXT NOT NULL UNIQUE CHECK (char_length(provider_transaction_id) BETWEEN 4 AND 128),
    amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    sandbox_mode BOOLEAN NOT NULL DEFAULT TRUE CHECK (sandbox_mode = TRUE),
    status TEXT NOT NULL CHECK (status IN ('confirmed', 'refund_pending', 'refunded', 'failed')),
    webhook_event_id UUID NULL REFERENCES payment_service.payment_webhook_events (id),
    settlement_sync_status TEXT NOT NULL DEFAULT 'not_applicable' CHECK (
        settlement_sync_status IN ('not_applicable', 'pending', 'synced', 'failed')
    ),
    settlement_confirmed_at TIMESTAMPTZ NULL,
    reconciled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_payment_tx_parties CHECK (payer_user_id <> recipient_user_id),
    CONSTRAINT fk_payment_tx_request
        FOREIGN KEY (payment_request_id, group_id)
        REFERENCES payment_service.payment_requests (id, group_id),
    CONSTRAINT fk_payment_tx_attempt
        FOREIGN KEY (payment_attempt_id, group_id)
        REFERENCES payment_service.payment_attempts (id, group_id),
    CONSTRAINT uq_payment_tx_id_group UNIQUE (id, group_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_tx_confirmed_request
    ON payment_service.payment_transactions (payment_request_id)
    WHERE status IN ('confirmed', 'refund_pending', 'refunded');
CREATE INDEX IF NOT EXISTS idx_payment_tx_group_created
    ON payment_service.payment_transactions (group_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_tx_payer
    ON payment_service.payment_transactions (payer_user_id, created_at DESC);

-- 5. Refund records (cumulative total enforced <= transaction amount_minor via trigger in 002)
CREATE TABLE IF NOT EXISTS payment_service.payment_refunds (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_transaction_id UUID NOT NULL,
    payment_request_id UUID NOT NULL,
    group_id UUID NOT NULL,
    requested_by UUID NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('mock_sandbox', 'razorpay_test')),
    provider_refund_id TEXT NOT NULL UNIQUE CHECK (char_length(provider_refund_id) BETWEEN 4 AND 128),
    idempotency_key UUID NOT NULL,
    amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    reason TEXT NULL CHECK (reason IS NULL OR char_length(reason) <= 300),
    status TEXT NOT NULL DEFAULT 'requested' CHECK (
        status IN ('requested', 'pending', 'processed', 'failed', 'cancelled')
    ),
    processed_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_payment_refund_tx
        FOREIGN KEY (payment_transaction_id, group_id)
        REFERENCES payment_service.payment_transactions (id, group_id),
    CONSTRAINT fk_payment_refund_req
        FOREIGN KEY (payment_request_id, group_id)
        REFERENCES payment_service.payment_requests (id, group_id),
    CONSTRAINT uq_payment_refund_idempotency UNIQUE (payment_transaction_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_payment_refunds_tx
    ON payment_service.payment_refunds (payment_transaction_id, created_at DESC);

-- 6. Append-only immutable audit log
CREATE TABLE IF NOT EXISTS payment_service.payment_audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id UUID NOT NULL,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('request', 'attempt', 'transaction', 'refund', 'webhook', 'lifecycle')),
    entity_id UUID NOT NULL,
    action TEXT NOT NULL CHECK (char_length(action) BETWEEN 2 AND 64),
    actor_id UUID NULL,
    before_state JSONB NULL,
    after_state JSONB NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payment_audit_group_created
    ON payment_service.payment_audit_logs (group_id, created_at DESC);

-- 7. Transactional event outbox (for future Notification Service cross-replica fan-out)
CREATE TABLE IF NOT EXISTS payment_service.payment_event_outbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id UUID NOT NULL,
    event_type TEXT NOT NULL CHECK (event_type IN (
        'payment.request_created',
        'payment.request_cancelled',
        'payment.request_expired',
        'payment.attempt_created',
        'payment.confirmed',
        'payment.failed',
        'payment.refund_requested',
        'payment.refunded',
        'payment.refund_failed',
        'payment.settlement_synced',
        'payment.settlement_sync_failed'
    )),
    payload JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'leased', 'delivered', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    lease_token UUID NULL,
    lease_expires_at TIMESTAMPTZ NULL,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_error TEXT NULL,
    delivered_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payment_outbox_due
    ON payment_service.payment_event_outbox (status, next_attempt_at, created_at)
    WHERE status IN ('pending', 'leased');

INSERT INTO payment_service.schema_migrations (version)
VALUES ('001_create_payment_tables')
ON CONFLICT (version) DO NOTHING;

COMMIT;
