-- PROPOSED ONLY — DO NOT APPLY TO SHARED SUPABASE WITHOUT EXPLICIT DB-OWNER APPROVAL.
-- Durable idempotency, monotonic ordering, and crash-safe retry ledger for
-- Auth-to-Messaging NotifyAccountLifecycle RPC (proto/messaging.proto).
-- Depends on: Messaging migrations 001, 002, and 003 (messaging_app role).
--
-- Rollback SQL (manual, run only if aborting deployment; drops lifecycle ledger):
--   BEGIN;
--   DROP FUNCTION IF EXISTS messaging_service.record_account_lifecycle_event(uuid, uuid, bigint, text, timestamptz);
--   DROP TABLE IF EXISTS messaging_service.account_lifecycle_events;
--   DROP TABLE IF EXISTS messaging_service.account_lifecycle_state;
--   COMMIT;

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS messaging_service.account_lifecycle_state (
    user_id uuid PRIMARY KEY,
    last_version bigint NOT NULL CHECK (last_version >= 1),
    last_status text NOT NULL CHECK (last_status IN ('ACTIVE', 'SUSPENDED', 'DELETED')),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS messaging_service.account_lifecycle_events (
    event_id uuid PRIMARY KEY,
    user_id uuid NOT NULL,
    account_version bigint NOT NULL CHECK (account_version >= 1),
    status text NOT NULL CHECK (status IN ('ACTIVE', 'SUSPENDED', 'DELETED')),
    occurred_at timestamptz NOT NULL,
    revocation_status text NOT NULL DEFAULT 'PENDING' CHECK (revocation_status IN ('PENDING', 'COMPLETED')),
    revocation_attempts integer NOT NULL DEFAULT 0 CHECK (revocation_attempts >= 0),
    last_error_code text,
    received_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    next_retry_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_msg_lifecycle_events_pending
    ON messaging_service.account_lifecycle_events (next_retry_at, received_at)
    WHERE revocation_status = 'PENDING';

ALTER TABLE messaging_service.account_lifecycle_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging_service.account_lifecycle_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON messaging_service.account_lifecycle_state, messaging_service.account_lifecycle_events
    FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON messaging_service.account_lifecycle_state, messaging_service.account_lifecycle_events
    TO service_role;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'messaging_app') THEN
        REVOKE ALL ON messaging_service.account_lifecycle_state, messaging_service.account_lifecycle_events
            FROM messaging_app;
        GRANT SELECT, INSERT, UPDATE ON messaging_service.account_lifecycle_state, messaging_service.account_lifecycle_events
            TO messaging_app;

        -- Explicit policies restricted strictly to service-level ledger operations (not actor-scoped user tables).
        DROP POLICY IF EXISTS p_msg_lifecycle_state_svc ON messaging_service.account_lifecycle_state;
        CREATE POLICY p_msg_lifecycle_state_svc ON messaging_service.account_lifecycle_state
            FOR ALL TO messaging_app USING (true) WITH CHECK (true);

        DROP POLICY IF EXISTS p_msg_lifecycle_events_svc ON messaging_service.account_lifecycle_events;
        CREATE POLICY p_msg_lifecycle_events_svc ON messaging_service.account_lifecycle_events
            FOR ALL TO messaging_app USING (true) WITH CHECK (true);
    END IF;
END $$;

CREATE OR REPLACE FUNCTION messaging_service.record_account_lifecycle_event(
    p_event_id uuid,
    p_user_id uuid,
    p_account_version bigint,
    p_status text,
    p_occurred_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_existing messaging_service.account_lifecycle_events%ROWTYPE;
    v_state messaging_service.account_lifecycle_state%ROWTYPE;
    v_stale boolean := false;
    v_inserted_id uuid;
BEGIN
    IF p_event_id IS NULL OR p_user_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_LIFECYCLE_ID';
    END IF;
    IF p_account_version IS NULL OR p_account_version < 1 THEN
        RAISE EXCEPTION 'INVALID_ACCOUNT_VERSION';
    END IF;
    IF p_status NOT IN ('ACTIVE', 'SUSPENDED', 'DELETED') THEN
        RAISE EXCEPTION 'INVALID_LIFECYCLE_STATUS';
    END IF;
    IF p_occurred_at IS NULL THEN
        RAISE EXCEPTION 'INVALID_OCCURRED_AT';
    END IF;

    INSERT INTO messaging_service.account_lifecycle_state (user_id, last_version, last_status, updated_at)
    VALUES (p_user_id, p_account_version, p_status, now())
    ON CONFLICT (user_id) DO NOTHING;

    SELECT *
      INTO v_state
      FROM messaging_service.account_lifecycle_state
     WHERE user_id = p_user_id
       FOR UPDATE;

    SELECT *
      INTO v_existing
      FROM messaging_service.account_lifecycle_events
     WHERE event_id = p_event_id
       FOR UPDATE;

    IF FOUND THEN
        v_stale := p_account_version < v_state.last_version;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'user_id', v_existing.user_id,
            'account_version', v_existing.account_version,
            'status', v_existing.status,
            'occurred_at', v_existing.occurred_at,
            'revocation_status', v_existing.revocation_status,
            'revocation_attempts', v_existing.revocation_attempts,
            'last_error_code', v_existing.last_error_code,
            'existed', true,
            'stale', v_stale
        );
    END IF;

    v_stale := p_account_version < v_state.last_version;
    IF NOT v_stale THEN
        UPDATE messaging_service.account_lifecycle_state
           SET last_version = p_account_version,
               last_status = p_status,
               updated_at = now()
         WHERE user_id = p_user_id;
    END IF;

    INSERT INTO messaging_service.account_lifecycle_events (
        event_id, user_id, account_version, status, occurred_at, revocation_status, next_retry_at
    )
    VALUES (
        p_event_id, p_user_id, p_account_version, p_status, p_occurred_at, 'PENDING', now()
    )
    RETURNING event_id INTO v_inserted_id;

    SELECT *
      INTO v_existing
      FROM messaging_service.account_lifecycle_events
     WHERE event_id = v_inserted_id;

    RETURN jsonb_build_object(
        'event_id', v_existing.event_id,
        'user_id', v_existing.user_id,
        'account_version', v_existing.account_version,
        'status', v_existing.status,
        'occurred_at', v_existing.occurred_at,
        'revocation_status', v_existing.revocation_status,
        'revocation_attempts', v_existing.revocation_attempts,
        'last_error_code', v_existing.last_error_code,
        'existed', false,
        'stale', v_stale
    );
END;
$$;

REVOKE ALL ON FUNCTION messaging_service.record_account_lifecycle_event(uuid, uuid, bigint, text, timestamptz)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION messaging_service.record_account_lifecycle_event(uuid, uuid, bigint, text, timestamptz)
    TO service_role;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'messaging_app') THEN
        GRANT EXECUTE ON FUNCTION messaging_service.record_account_lifecycle_event(uuid, uuid, bigint, text, timestamptz)
            TO messaging_app;
    END IF;
END $$;

COMMIT;
