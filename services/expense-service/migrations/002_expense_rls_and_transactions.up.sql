-- Phase 11 (CU-71): Expense Service Integrity Triggers, Account Lifecycle State,
-- Least-Privilege Role (expense_app, NOBYPASSRLS), and Transaction-Scoped RLS Policies.

BEGIN;

-- 1. Account lifecycle state table (monotonic ordering matching Group 017 / Messaging 004)
CREATE TABLE IF NOT EXISTS expense_service.account_lifecycle_state (
    user_id UUID PRIMARY KEY,
    status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'SUSPENDED', 'DELETED')),
    account_version BIGINT NOT NULL CHECK (account_version >= 1),
    last_event_id UUID NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS expense_service.account_lifecycle_events (
    event_id UUID PRIMARY KEY,
    user_id UUID NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'SUSPENDED', 'DELETED')),
    account_version BIGINT NOT NULL CHECK (account_version >= 1),
    occurred_at TIMESTAMPTZ NOT NULL,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Immutable audit log enforcement (blocks UPDATE and DELETE even by owner)
CREATE OR REPLACE FUNCTION expense_service.block_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    RAISE EXCEPTION 'expense_audit_logs is immutable (operation % denied)', TG_OP
        USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS trg_expense_audit_logs_immutable ON expense_service.expense_audit_logs;
CREATE TRIGGER trg_expense_audit_logs_immutable
    BEFORE UPDATE OR DELETE ON expense_service.expense_audit_logs
    FOR EACH ROW
    EXECUTE FUNCTION expense_service.block_audit_log_mutation();

-- 3. Deferred split-total integrity trigger: every ACTIVE expense MUST have >= 1
--    included participant and SUM(share_minor) = amount_minor at transaction COMMIT.
CREATE OR REPLACE FUNCTION expense_service.verify_expense_split_total()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
    v_expense_id UUID;
    v_amount BIGINT;
    v_status TEXT;
    v_sum BIGINT;
    v_cnt INTEGER;
BEGIN
    IF TG_TABLE_NAME = 'expenses' THEN
        v_expense_id := NEW.id;
    ELSE
        v_expense_id := COALESCE(NEW.expense_id, OLD.expense_id);
    END IF;

    SELECT e.amount_minor, e.status
    INTO v_amount, v_status
    FROM expense_service.expenses e
    WHERE e.id = v_expense_id;

    -- Row deleted (e.g. rollback/cleanup) or voided: skip split sum check.
    IF NOT FOUND OR v_status <> 'active' THEN
        RETURN NULL;
    END IF;

    SELECT COALESCE(SUM(p.share_minor), 0), COUNT(*)
    INTO v_sum, v_cnt
    FROM expense_service.expense_participants p
    WHERE p.expense_id = v_expense_id
      AND p.is_included = TRUE;

    IF v_cnt < 1 THEN
        RAISE EXCEPTION 'EXPENSE_SPLIT_INVALID: active expense % must have at least one participant', v_expense_id
            USING ERRCODE = '23514';
    END IF;

    IF v_sum <> v_amount THEN
        RAISE EXCEPTION 'EXPENSE_SPLIT_MISMATCH: expense % shares sum (%) != amount_minor (%)', v_expense_id, v_sum, v_amount
            USING ERRCODE = '23514';
    END IF;

    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_expenses_verify_split ON expense_service.expenses;
CREATE CONSTRAINT TRIGGER trg_expenses_verify_split
    AFTER INSERT OR UPDATE ON expense_service.expenses
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW
    EXECUTE FUNCTION expense_service.verify_expense_split_total();

DROP TRIGGER IF EXISTS trg_expense_participants_verify_split ON expense_service.expense_participants;
CREATE CONSTRAINT TRIGGER trg_expense_participants_verify_split
    AFTER INSERT OR UPDATE OR DELETE ON expense_service.expense_participants
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW
    EXECUTE FUNCTION expense_service.verify_expense_split_total();

-- 4. Least-privilege runtime role (NOLOGIN here; login password provisioned privately at cutover)
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'expense_app') THEN
        CREATE ROLE expense_app NOLOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
    END IF;
END;
$$;

-- Helper functions reading transaction-local GUCs (fail closed to NULL when unset)
CREATE OR REPLACE FUNCTION expense_service.current_group_id()
RETURNS UUID
LANGUAGE SQL
STABLE
SET search_path = ''
AS $$
    SELECT NULLIF(current_setting('app.current_group_id', true), '')::UUID;
$$;

CREATE OR REPLACE FUNCTION expense_service.current_user_id()
RETURNS UUID
LANGUAGE SQL
STABLE
SET search_path = ''
AS $$
    SELECT NULLIF(current_setting('app.current_user_id', true), '')::UUID;
$$;

CREATE OR REPLACE FUNCTION expense_service.is_service_scope()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SET search_path = ''
AS $$
    SELECT current_setting('app.service_scope', true) = 'service';
$$;

-- 5. Enable & force RLS on all tenant tables
ALTER TABLE expense_service.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expenses FORCE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expense_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expense_participants FORCE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expense_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expense_settlements FORCE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expense_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expense_receipts FORCE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expense_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expense_audit_logs FORCE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expense_event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_service.expense_event_outbox FORCE ROW LEVEL SECURITY;
ALTER TABLE expense_service.account_lifecycle_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_service.account_lifecycle_state FORCE ROW LEVEL SECURITY;
ALTER TABLE expense_service.account_lifecycle_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_service.account_lifecycle_events FORCE ROW LEVEL SECURITY;

-- Drop & recreate policies idempotently
DROP POLICY IF EXISTS expenses_group_scope ON expense_service.expenses;
CREATE POLICY expenses_group_scope ON expense_service.expenses
    FOR ALL
    TO expense_app
    USING (
        expense_service.is_service_scope()
        OR (group_id = expense_service.current_group_id() AND expense_service.current_user_id() IS NOT NULL)
    )
    WITH CHECK (
        expense_service.is_service_scope()
        OR (group_id = expense_service.current_group_id() AND expense_service.current_user_id() IS NOT NULL)
    );

DROP POLICY IF EXISTS expense_participants_group_scope ON expense_service.expense_participants;
CREATE POLICY expense_participants_group_scope ON expense_service.expense_participants
    FOR ALL
    TO expense_app
    USING (
        expense_service.is_service_scope()
        OR (group_id = expense_service.current_group_id() AND expense_service.current_user_id() IS NOT NULL)
    )
    WITH CHECK (
        expense_service.is_service_scope()
        OR (group_id = expense_service.current_group_id() AND expense_service.current_user_id() IS NOT NULL)
    );

DROP POLICY IF EXISTS expense_settlements_group_scope ON expense_service.expense_settlements;
CREATE POLICY expense_settlements_group_scope ON expense_service.expense_settlements
    FOR ALL
    TO expense_app
    USING (
        expense_service.is_service_scope()
        OR (group_id = expense_service.current_group_id() AND expense_service.current_user_id() IS NOT NULL)
    )
    WITH CHECK (
        expense_service.is_service_scope()
        OR (group_id = expense_service.current_group_id() AND expense_service.current_user_id() IS NOT NULL)
    );

DROP POLICY IF EXISTS expense_receipts_group_scope ON expense_service.expense_receipts;
CREATE POLICY expense_receipts_group_scope ON expense_service.expense_receipts
    FOR ALL
    TO expense_app
    USING (
        expense_service.is_service_scope()
        OR (group_id = expense_service.current_group_id() AND expense_service.current_user_id() IS NOT NULL)
    )
    WITH CHECK (
        expense_service.is_service_scope()
        OR (group_id = expense_service.current_group_id() AND expense_service.current_user_id() IS NOT NULL)
    );

DROP POLICY IF EXISTS expense_audit_logs_select_insert ON expense_service.expense_audit_logs;
CREATE POLICY expense_audit_logs_select_insert ON expense_service.expense_audit_logs
    FOR SELECT
    TO expense_app
    USING (
        expense_service.is_service_scope()
        OR (group_id = expense_service.current_group_id() AND expense_service.current_user_id() IS NOT NULL)
    );

DROP POLICY IF EXISTS expense_audit_logs_insert ON expense_service.expense_audit_logs;
CREATE POLICY expense_audit_logs_insert ON expense_service.expense_audit_logs
    FOR INSERT
    TO expense_app
    WITH CHECK (
        expense_service.is_service_scope()
        OR (group_id = expense_service.current_group_id() AND actor_id = expense_service.current_user_id())
    );

DROP POLICY IF EXISTS expense_outbox_rw ON expense_service.expense_event_outbox;
CREATE POLICY expense_outbox_rw ON expense_service.expense_event_outbox
    FOR ALL
    TO expense_app
    USING (
        expense_service.is_service_scope()
        OR (group_id = expense_service.current_group_id() AND expense_service.current_user_id() IS NOT NULL)
    )
    WITH CHECK (
        expense_service.is_service_scope()
        OR (group_id = expense_service.current_group_id() AND expense_service.current_user_id() IS NOT NULL)
    );

DROP POLICY IF EXISTS expense_lifecycle_state_service ON expense_service.account_lifecycle_state;
CREATE POLICY expense_lifecycle_state_service ON expense_service.account_lifecycle_state
    FOR ALL
    TO expense_app
    USING (expense_service.is_service_scope())
    WITH CHECK (expense_service.is_service_scope());

DROP POLICY IF EXISTS expense_lifecycle_events_service ON expense_service.account_lifecycle_events;
CREATE POLICY expense_lifecycle_events_service ON expense_service.account_lifecycle_events
    FOR ALL
    TO expense_app
    USING (expense_service.is_service_scope())
    WITH CHECK (expense_service.is_service_scope());

-- 6. Strict privileges (revoke PUBLIC/anon/authenticated; minimal grants to expense_app)
REVOKE ALL ON SCHEMA expense_service FROM PUBLIC;
GRANT USAGE ON SCHEMA expense_service TO expense_app;

REVOKE ALL ON ALL TABLES IN SCHEMA expense_service FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON expense_service.expenses TO expense_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON expense_service.expense_participants TO expense_app;
GRANT SELECT, INSERT, UPDATE ON expense_service.expense_settlements TO expense_app;
GRANT SELECT, INSERT ON expense_service.expense_receipts TO expense_app;
GRANT SELECT, INSERT ON expense_service.expense_audit_logs TO expense_app;
GRANT SELECT, INSERT, UPDATE ON expense_service.expense_event_outbox TO expense_app;
GRANT SELECT, INSERT, UPDATE ON expense_service.account_lifecycle_state TO expense_app;
GRANT SELECT, INSERT ON expense_service.account_lifecycle_events TO expense_app;
GRANT SELECT ON expense_service.schema_migrations TO expense_app;

GRANT EXECUTE ON FUNCTION
    expense_service.current_group_id(),
    expense_service.current_user_id(),
    expense_service.is_service_scope(),
    expense_service.verify_expense_split_total(),
    expense_service.block_audit_log_mutation()
TO expense_app;

INSERT INTO expense_service.schema_migrations (version)
VALUES ('002_expense_rls_and_transactions')
ON CONFLICT (version) DO NOTHING;

COMMIT;
