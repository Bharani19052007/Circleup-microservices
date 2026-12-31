-- Phase 11 (CU-71): Expense Service Core Schema & Tables
-- Uses integer minor units (paise/cents) — never floating-point money.
-- Stores user_id / group_id / media_id as UUID without cross-schema cascade FKs
-- so financial history survives membership removal or account deletion.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SCHEMA IF NOT EXISTS expense_service;

CREATE TABLE IF NOT EXISTS expense_service.schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 1. Expenses
CREATE TABLE expense_service.expenses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id UUID NOT NULL,
    created_by UUID NOT NULL,
    paid_by UUID NOT NULL,
    description TEXT NOT NULL CHECK (CHAR_LENGTH(TRIM(description)) BETWEEN 1 AND 200),
    category TEXT NOT NULL DEFAULT 'other' CHECK (
        category IN ('food', 'travel', 'stay', 'shopping', 'utilities', 'entertainment', 'health', 'transport', 'other')
    ),
    amount_minor BIGINT NOT NULL CHECK (amount_minor > 0 AND amount_minor <= 99999999999),
    currency CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
    split_method TEXT NOT NULL CHECK (split_method IN ('equal', 'exact', 'percentage', 'shares')),
    expense_date DATE NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'voided')),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    client_expense_id UUID NOT NULL,
    receipt_media_id UUID,
    notes TEXT CHECK (notes IS NULL OR CHAR_LENGTH(notes) <= 500),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    voided_at TIMESTAMPTZ,
    voided_by UUID,
    void_reason TEXT CHECK (void_reason IS NULL OR CHAR_LENGTH(void_reason) <= 300),
    CONSTRAINT expenses_id_group_unique UNIQUE (id, group_id),
    CONSTRAINT expenses_idempotency_unique UNIQUE (group_id, created_by, client_expense_id),
    CONSTRAINT expenses_void_consistency CHECK (
        (status = 'active' AND voided_at IS NULL AND voided_by IS NULL) OR
        (status = 'voided' AND voided_at IS NOT NULL AND voided_by IS NOT NULL)
    )
);

CREATE INDEX idx_expenses_group_date
    ON expense_service.expenses (group_id, expense_date DESC, created_at DESC);
CREATE INDEX idx_expenses_group_category
    ON expense_service.expenses (group_id, category)
    WHERE status = 'active';
CREATE INDEX idx_expenses_group_payer
    ON expense_service.expenses (group_id, paid_by)
    WHERE status = 'active';
CREATE INDEX idx_expenses_group_status
    ON expense_service.expenses (group_id, status);

-- 2. Expense Participants (composite FK guarantees same group_id as parent expense)
CREATE TABLE expense_service.expense_participants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    expense_id UUID NOT NULL,
    group_id UUID NOT NULL,
    user_id UUID NOT NULL,
    share_minor BIGINT NOT NULL CHECK (share_minor >= 0 AND share_minor <= 99999999999),
    percentage_bps INTEGER CHECK (percentage_bps IS NULL OR (percentage_bps >= 0 AND percentage_bps <= 10000)),
    share_weight INTEGER CHECK (share_weight IS NULL OR (share_weight >= 1 AND share_weight <= 1000000)),
    is_included BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT expense_participants_expense_group_fk
        FOREIGN KEY (expense_id, group_id)
        REFERENCES expense_service.expenses (id, group_id)
        ON DELETE CASCADE,
    CONSTRAINT expense_participants_unique_user UNIQUE (expense_id, user_id)
);

CREATE INDEX idx_expense_participants_group_user
    ON expense_service.expense_participants (group_id, user_id);
CREATE INDEX idx_expense_participants_expense
    ON expense_service.expense_participants (expense_id);

-- 3. Manual Settlements (NO real-money payment gateway in Phase 11)
CREATE TABLE expense_service.expense_settlements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id UUID NOT NULL,
    from_user_id UUID NOT NULL,
    to_user_id UUID NOT NULL,
    amount_minor BIGINT NOT NULL CHECK (amount_minor > 0 AND amount_minor <= 99999999999),
    currency CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
    method TEXT NOT NULL DEFAULT 'manual' CHECK (
        method IN ('manual', 'cash', 'upi_manual', 'bank_transfer_manual')
    ),
    reference_note TEXT CHECK (reference_note IS NULL OR CHAR_LENGTH(reference_note) <= 200),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'cancelled')),
    created_by UUID NOT NULL,
    confirmed_by UUID,
    confirmed_at TIMESTAMPTZ,
    cancelled_by UUID,
    cancelled_at TIMESTAMPTZ,
    cancel_reason TEXT CHECK (cancel_reason IS NULL OR CHAR_LENGTH(cancel_reason) <= 300),
    client_settlement_id UUID NOT NULL,
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT settlements_distinct_parties CHECK (from_user_id <> to_user_id),
    CONSTRAINT settlements_idempotency_unique UNIQUE (group_id, created_by, client_settlement_id),
    CONSTRAINT settlements_status_consistency CHECK (
        (status = 'pending' AND confirmed_at IS NULL AND cancelled_at IS NULL) OR
        (status = 'confirmed' AND confirmed_at IS NOT NULL AND confirmed_by IS NOT NULL AND cancelled_at IS NULL) OR
        (status = 'cancelled' AND cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL AND confirmed_at IS NULL)
    )
);

CREATE INDEX idx_settlements_group_status
    ON expense_service.expense_settlements (group_id, status, created_at DESC);
CREATE INDEX idx_settlements_group_parties
    ON expense_service.expense_settlements (group_id, from_user_id, to_user_id, currency)
    WHERE status IN ('pending', 'confirmed');

-- 4. Authorized Expense Receipts (references Media Service media_id)
CREATE TABLE expense_service.expense_receipts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    expense_id UUID NOT NULL,
    group_id UUID NOT NULL,
    media_id UUID NOT NULL,
    uploaded_by UUID NOT NULL,
    file_name TEXT NOT NULL CHECK (CHAR_LENGTH(TRIM(file_name)) BETWEEN 1 AND 255),
    mime_type TEXT NOT NULL CHECK (CHAR_LENGTH(TRIM(mime_type)) BETWEEN 1 AND 100),
    file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT expense_receipts_expense_group_fk
        FOREIGN KEY (expense_id, group_id)
        REFERENCES expense_service.expenses (id, group_id)
        ON DELETE CASCADE,
    CONSTRAINT expense_receipts_unique_media UNIQUE (expense_id, media_id)
);

CREATE INDEX idx_expense_receipts_group
    ON expense_service.expense_receipts (group_id, expense_id);

-- 5. Immutable Append-Only Audit Log
CREATE TABLE expense_service.expense_audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id UUID NOT NULL,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('expense', 'settlement', 'receipt')),
    entity_id UUID NOT NULL,
    action TEXT NOT NULL CHECK (
        action IN (
            'created',
            'updated',
            'voided',
            'receipt_attached',
            'settlement_recorded',
            'settlement_confirmed',
            'settlement_cancelled'
        )
    ),
    actor_id UUID NOT NULL,
    before_state JSONB,
    after_state JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_audit_logs_group_created
    ON expense_service.expense_audit_logs (group_id, created_at DESC);
CREATE INDEX idx_audit_logs_entity
    ON expense_service.expense_audit_logs (entity_type, entity_id);

-- 6. Transactional Event Outbox (for Messaging notifications / future subscribers)
CREATE TABLE expense_service.expense_event_outbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id UUID NOT NULL,
    event_type TEXT NOT NULL CHECK (
        event_type IN (
            'expense.created',
            'expense.updated',
            'expense.voided',
            'expense.receipt_attached',
            'settlement.recorded',
            'settlement.confirmed',
            'settlement.cancelled'
        )
    ),
    payload JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'leased', 'delivered', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    lease_token UUID,
    lease_expires_at TIMESTAMPTZ,
    last_error TEXT CHECK (last_error IS NULL OR CHAR_LENGTH(last_error) <= 300),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    delivered_at TIMESTAMPTZ
);

CREATE INDEX idx_expense_outbox_pending
    ON expense_service.expense_event_outbox (status, next_attempt_at)
    WHERE status IN ('pending', 'leased');

INSERT INTO expense_service.schema_migrations (version)
VALUES ('001_create_expense_tables')
ON CONFLICT (version) DO NOTHING;

COMMIT;
