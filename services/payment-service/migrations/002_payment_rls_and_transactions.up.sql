-- Phase 12.1 (CU-76): Payment Service Integrity Triggers, Refund Bounds, Account Lifecycle State,
-- Restricted payment_app Role (NOLOGIN NOBYPASSRLS), and Forced RLS Policies.
-- LOCAL MIGRATION ONLY — DO NOT APPLY TO SHARED SUPABASE WITHOUT DB-OWNER APPROVAL.

BEGIN;

-- 1. Account lifecycle state tables (monotonic account_version ordering)
CREATE TABLE IF NOT EXISTS payment_service.account_lifecycle_state (
    user_id UUID PRIMARY KEY,
    status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'SUSPENDED', 'DELETED')),
    account_version BIGINT NOT NULL CHECK (account_version >= 1),
    last_event_id UUID NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payment_service.account_lifecycle_events (
    event_id UUID PRIMARY KEY,
    user_id UUID NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'SUSPENDED', 'DELETED')),
    account_version BIGINT NOT NULL CHECK (account_version >= 1),
    occurred_at TIMESTAMPTZ NOT NULL,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Immutable audit log enforcement (blocks UPDATE and DELETE)
CREATE OR REPLACE FUNCTION payment_service.block_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    RAISE EXCEPTION 'payment_audit_logs is immutable (operation % denied)', TG_OP
        USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS trg_payment_audit_logs_immutable ON payment_service.payment_audit_logs;
CREATE TRIGGER trg_payment_audit_logs_immutable
    BEFORE UPDATE OR DELETE ON payment_service.payment_audit_logs
    FOR EACH ROW
    EXECUTE FUNCTION payment_service.block_audit_log_mutation();

-- 3. Protect immutable financial columns on payment_transactions (blocks DELETE & amount/party rewrites)
CREATE OR REPLACE FUNCTION payment_service.guard_payment_transaction_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'payment_transactions is immutable (DELETE denied)'
            USING ERRCODE = '55000';
    END IF;

    IF NEW.id <> OLD.id
       OR NEW.payment_request_id <> OLD.payment_request_id
       OR NEW.payment_attempt_id <> OLD.payment_attempt_id
       OR NEW.group_id <> OLD.group_id
       OR NEW.payer_user_id <> OLD.payer_user_id
       OR NEW.recipient_user_id <> OLD.recipient_user_id
       OR NEW.provider <> OLD.provider
       OR NEW.provider_order_id <> OLD.provider_order_id
       OR NEW.provider_transaction_id <> OLD.provider_transaction_id
       OR NEW.amount_minor <> OLD.amount_minor
       OR NEW.currency <> OLD.currency THEN
        RAISE EXCEPTION 'payment_transactions core financial fields are immutable'
            USING ERRCODE = '55000';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_payment_transactions_immutable ON payment_service.payment_transactions;
CREATE TRIGGER trg_payment_transactions_immutable
    BEFORE UPDATE OR DELETE ON payment_service.payment_transactions
    FOR EACH ROW
    EXECUTE FUNCTION payment_service.guard_payment_transaction_immutability();

-- 4. Refund ceiling trigger: total non-failed/non-cancelled refunds cannot exceed transaction amount_minor
CREATE OR REPLACE FUNCTION payment_service.verify_refund_ceiling()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
    v_tx_amount BIGINT;
    v_tx_currency CHAR(3);
    v_refund_sum BIGINT;
BEGIN
    IF NEW.status IN ('failed', 'cancelled') THEN
        RETURN NEW;
    END IF;

    SELECT amount_minor, currency
    INTO v_tx_amount, v_tx_currency
    FROM payment_service.payment_transactions
    WHERE id = NEW.payment_transaction_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'REFUND_TRANSACTION_NOT_FOUND' USING ERRCODE = '23503';
    END IF;

    IF NEW.currency <> v_tx_currency THEN
        RAISE EXCEPTION 'REFUND_CURRENCY_MISMATCH' USING ERRCODE = '23514';
    END IF;

    SELECT COALESCE(SUM(amount_minor), 0)
    INTO v_refund_sum
    FROM payment_service.payment_refunds
    WHERE payment_transaction_id = NEW.payment_transaction_id
      AND status IN ('requested', 'pending', 'processed')
      AND id <> NEW.id;

    IF v_refund_sum + NEW.amount_minor > v_tx_amount THEN
        RAISE EXCEPTION 'REFUND_EXCEEDS_TRANSACTION_AMOUNT'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_payment_refunds_ceiling ON payment_service.payment_refunds;
CREATE TRIGGER trg_payment_refunds_ceiling
    BEFORE INSERT OR UPDATE ON payment_service.payment_refunds
    FOR EACH ROW
    EXECUTE FUNCTION payment_service.verify_refund_ceiling();

-- 5. Least-privilege runtime role (NOLOGIN until cutover password provisioned privately)
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'payment_app') THEN
        CREATE ROLE payment_app NOLOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
    END IF;
END;
$$;

-- Helper functions reading transaction-local GUCs (fail closed to NULL when unset)
CREATE OR REPLACE FUNCTION payment_service.current_group_id()
RETURNS UUID
LANGUAGE SQL
STABLE
SET search_path = ''
AS $$
    SELECT NULLIF(current_setting('app.current_group_id', true), '')::UUID;
$$;

CREATE OR REPLACE FUNCTION payment_service.current_user_id()
RETURNS UUID
LANGUAGE SQL
STABLE
SET search_path = ''
AS $$
    SELECT NULLIF(current_setting('app.current_user_id', true), '')::UUID;
$$;

CREATE OR REPLACE FUNCTION payment_service.is_service_scope()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SET search_path = ''
AS $$
    SELECT current_setting('app.service_scope', true) = 'service';
$$;

-- 6. Enable & FORCE RLS on all 9 tenant/lifecycle/audit/outbox tables
ALTER TABLE payment_service.payment_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_service.payment_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_service.payment_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_service.payment_attempts FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_service.payment_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_service.payment_webhook_events FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_service.payment_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_service.payment_transactions FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_service.payment_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_service.payment_refunds FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_service.payment_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_service.payment_audit_logs FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_service.payment_event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_service.payment_event_outbox FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_service.account_lifecycle_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_service.account_lifecycle_state FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_service.account_lifecycle_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_service.account_lifecycle_events FORCE ROW LEVEL SECURITY;

-- Policies
DROP POLICY IF EXISTS payment_requests_scope ON payment_service.payment_requests;
CREATE POLICY payment_requests_scope ON payment_service.payment_requests
    FOR ALL TO payment_app
    USING (
        payment_service.is_service_scope()
        OR (group_id = payment_service.current_group_id() AND payment_service.current_user_id() IS NOT NULL)
    )
    WITH CHECK (
        payment_service.is_service_scope()
        OR (group_id = payment_service.current_group_id() AND payment_service.current_user_id() IS NOT NULL)
    );

DROP POLICY IF EXISTS payment_attempts_scope ON payment_service.payment_attempts;
CREATE POLICY payment_attempts_scope ON payment_service.payment_attempts
    FOR ALL TO payment_app
    USING (
        payment_service.is_service_scope()
        OR (group_id = payment_service.current_group_id() AND payment_service.current_user_id() IS NOT NULL)
    )
    WITH CHECK (
        payment_service.is_service_scope()
        OR (group_id = payment_service.current_group_id() AND payment_service.current_user_id() IS NOT NULL)
    );

DROP POLICY IF EXISTS payment_webhook_events_service ON payment_service.payment_webhook_events;
CREATE POLICY payment_webhook_events_service ON payment_service.payment_webhook_events
    FOR ALL TO payment_app
    USING (payment_service.is_service_scope())
    WITH CHECK (payment_service.is_service_scope());

DROP POLICY IF EXISTS payment_transactions_scope ON payment_service.payment_transactions;
CREATE POLICY payment_transactions_scope ON payment_service.payment_transactions
    FOR ALL TO payment_app
    USING (
        payment_service.is_service_scope()
        OR (group_id = payment_service.current_group_id() AND payment_service.current_user_id() IS NOT NULL)
    )
    WITH CHECK (
        payment_service.is_service_scope()
        OR (group_id = payment_service.current_group_id() AND payment_service.current_user_id() IS NOT NULL)
    );

DROP POLICY IF EXISTS payment_refunds_scope ON payment_service.payment_refunds;
CREATE POLICY payment_refunds_scope ON payment_service.payment_refunds
    FOR ALL TO payment_app
    USING (
        payment_service.is_service_scope()
        OR (group_id = payment_service.current_group_id() AND payment_service.current_user_id() IS NOT NULL)
    )
    WITH CHECK (
        payment_service.is_service_scope()
        OR (group_id = payment_service.current_group_id() AND payment_service.current_user_id() IS NOT NULL)
    );

DROP POLICY IF EXISTS payment_audit_logs_select ON payment_service.payment_audit_logs;
CREATE POLICY payment_audit_logs_select ON payment_service.payment_audit_logs
    FOR SELECT TO payment_app
    USING (
        payment_service.is_service_scope()
        OR (group_id = payment_service.current_group_id() AND payment_service.current_user_id() IS NOT NULL)
    );

DROP POLICY IF EXISTS payment_audit_logs_insert ON payment_service.payment_audit_logs;
CREATE POLICY payment_audit_logs_insert ON payment_service.payment_audit_logs
    FOR INSERT TO payment_app
    WITH CHECK (
        payment_service.is_service_scope()
        OR (group_id = payment_service.current_group_id() AND actor_id = payment_service.current_user_id())
    );

DROP POLICY IF EXISTS payment_outbox_select_insert ON payment_service.payment_event_outbox;
CREATE POLICY payment_outbox_select_insert ON payment_service.payment_event_outbox
    FOR SELECT TO payment_app
    USING (
        payment_service.is_service_scope()
        OR (group_id = payment_service.current_group_id() AND payment_service.current_user_id() IS NOT NULL)
    );

DROP POLICY IF EXISTS payment_outbox_insert ON payment_service.payment_event_outbox;
CREATE POLICY payment_outbox_insert ON payment_service.payment_event_outbox
    FOR INSERT TO payment_app
    WITH CHECK (
        payment_service.is_service_scope()
        OR (group_id = payment_service.current_group_id() AND payment_service.current_user_id() IS NOT NULL)
    );

DROP POLICY IF EXISTS payment_outbox_service_update ON payment_service.payment_event_outbox;
CREATE POLICY payment_outbox_service_update ON payment_service.payment_event_outbox
    FOR UPDATE TO payment_app
    USING (payment_service.is_service_scope())
    WITH CHECK (payment_service.is_service_scope());

DROP POLICY IF EXISTS payment_lifecycle_state_service ON payment_service.account_lifecycle_state;
CREATE POLICY payment_lifecycle_state_service ON payment_service.account_lifecycle_state
    FOR ALL TO payment_app
    USING (payment_service.is_service_scope())
    WITH CHECK (payment_service.is_service_scope());

DROP POLICY IF EXISTS payment_lifecycle_events_service ON payment_service.account_lifecycle_events;
CREATE POLICY payment_lifecycle_events_service ON payment_service.account_lifecycle_events
    FOR ALL TO payment_app
    USING (payment_service.is_service_scope())
    WITH CHECK (payment_service.is_service_scope());

-- 7. Strict privileges (revoke PUBLIC/EXECUTE; NO DELETE grant anywhere)
REVOKE ALL ON SCHEMA payment_service FROM PUBLIC;
GRANT USAGE ON SCHEMA payment_service TO payment_app;

REVOKE ALL ON ALL TABLES IN SCHEMA payment_service FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON payment_service.payment_requests TO payment_app;
GRANT SELECT, INSERT, UPDATE ON payment_service.payment_attempts TO payment_app;
GRANT SELECT, INSERT, UPDATE ON payment_service.payment_webhook_events TO payment_app;
GRANT SELECT, INSERT ON payment_service.payment_transactions TO payment_app;
GRANT UPDATE (status, settlement_sync_status, settlement_confirmed_at) ON payment_service.payment_transactions TO payment_app;
GRANT SELECT, INSERT, UPDATE ON payment_service.payment_refunds TO payment_app;
GRANT SELECT, INSERT ON payment_service.payment_audit_logs TO payment_app;
GRANT SELECT, INSERT ON payment_service.payment_event_outbox TO payment_app;
GRANT UPDATE (status, attempts, lease_token, lease_expires_at, next_attempt_at, last_error, delivered_at)
    ON payment_service.payment_event_outbox TO payment_app;
GRANT SELECT, INSERT, UPDATE ON payment_service.account_lifecycle_state TO payment_app;
GRANT SELECT, INSERT ON payment_service.account_lifecycle_events TO payment_app;
GRANT SELECT ON payment_service.schema_migrations TO payment_app;

REVOKE EXECUTE ON FUNCTION
    payment_service.current_group_id(),
    payment_service.current_user_id(),
    payment_service.is_service_scope(),
    payment_service.block_audit_log_mutation(),
    payment_service.guard_payment_transaction_immutability(),
    payment_service.verify_refund_ceiling()
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
    payment_service.current_group_id(),
    payment_service.current_user_id(),
    payment_service.is_service_scope(),
    payment_service.block_audit_log_mutation(),
    payment_service.guard_payment_transaction_immutability(),
    payment_service.verify_refund_ceiling()
TO payment_app;

INSERT INTO payment_service.schema_migrations (version)
VALUES ('002_payment_rls_and_transactions')
ON CONFLICT (version) DO NOTHING;

COMMIT;
