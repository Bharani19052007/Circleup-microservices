-- PROPOSED GROUP MIGRATION 018 — Automated deleted-user membership cleanup.
-- Additive after 017_proposed_account_lifecycle.sql. DO NOT apply to shared
-- Supabase without explicit DB-owner and Group-owner approval.
--
-- Guarantees:
--   1. Only non-stale DELETED events enqueue membership cleanup jobs.
--      ACTIVE and SUSPENDED events never delete group memberships.
--   2. OWNER memberships are NEVER automatically deleted; they are durably
--      recorded as OWNER_PROTECTED (event membership_cleanup_status = REVIEW_REQUIRED).
--   3. Eligible MEMBER removals are fenced by exact membership generation UUID
--      (WHERE id = job.membership_id AND user_id = job.user_id AND role = 'MEMBER').
--   4. Deleting from group_service.group_members fires existing queue_location_member
--      trigger atomically, reusing location_cleanup_outbox and location-cleanup-worker.
--   5. guard_deleted_account_membership trigger blocks resurrection (accept_invitation,
--      join_group_by_link, create_group, or direct insert) and blocks promoting a
--      DELETED user to OWNER. Existing ownership transfer away from a deleted OWNER
--      (UPDATE role = 'MEMBER') remains allowed.
--   6. Historical group_invitations rows and audit records are preserved untouched.
--
-- Manual rollback SQL (note: rollback does NOT restore already-deleted MEMBER rows):
--   BEGIN;
--   DROP TRIGGER IF EXISTS guard_deleted_account_membership ON group_service.group_members;
--   DROP FUNCTION IF EXISTS group_service.guard_deleted_account_membership();
--   DROP FUNCTION IF EXISTS group_service.process_deleted_user_memberships(uuid, integer);
--   -- Restore 017 record_account_lifecycle_event definition (see 017_proposed_account_lifecycle.sql)
--   DROP TABLE IF EXISTS group_service.account_lifecycle_membership_jobs;
--   ALTER TABLE group_service.account_lifecycle_events DROP COLUMN IF EXISTS membership_cleanup_status;
--   NOTIFY pgrst, 'reload schema';
--   COMMIT;

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE group_service.account_lifecycle_events
    ADD COLUMN IF NOT EXISTS membership_cleanup_status text NOT NULL DEFAULT 'NOT_REQUIRED';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'account_lifecycle_events_membership_cleanup_status_check'
          AND conrelid = 'group_service.account_lifecycle_events'::regclass
    ) THEN
        ALTER TABLE group_service.account_lifecycle_events
            ADD CONSTRAINT account_lifecycle_events_membership_cleanup_status_check
            CHECK (membership_cleanup_status IN ('NOT_REQUIRED', 'PENDING', 'COMPLETED', 'REVIEW_REQUIRED'));
    END IF;
END;
$$;

-- Durable, idempotent per-(event_id, membership_id) cleanup ledger.
-- Intentionally NO ON DELETE CASCADE on group_id or membership_id so audit survives removal.
CREATE TABLE IF NOT EXISTS group_service.account_lifecycle_membership_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES group_service.account_lifecycle_events(event_id),
    user_id uuid NOT NULL,
    group_id uuid NOT NULL,
    membership_id uuid NOT NULL,
    role_at_event text NOT NULL CHECK (role_at_event IN ('OWNER', 'MEMBER')),
    status text NOT NULL CHECK (status IN ('PENDING', 'REMOVED', 'SKIPPED_NOT_FOUND', 'OWNER_PROTECTED', 'FAILED')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_error_code text,
    location_outbox_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    processed_at timestamptz,
    UNIQUE (event_id, membership_id)
);

CREATE INDEX IF NOT EXISTS idx_lifecycle_membership_jobs_pending
    ON group_service.account_lifecycle_membership_jobs (event_id, group_id, membership_id)
    WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_lifecycle_membership_jobs_review
    ON group_service.account_lifecycle_membership_jobs (user_id, group_id)
    WHERE status = 'OWNER_PROTECTED';

ALTER TABLE group_service.account_lifecycle_membership_jobs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON group_service.account_lifecycle_membership_jobs
    FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON group_service.account_lifecycle_membership_jobs
    TO service_role;

-- Prevent deleted-account membership resurrection (accept_invitation, join_group_by_link,
-- create_group, or direct insert) and prevent promoting a DELETED user to OWNER.
-- Allows demoting a DELETED OWNER to MEMBER during a future approved ownership transfer.
CREATE OR REPLACE FUNCTION group_service.guard_deleted_account_membership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_last_status text;
BEGIN
    IF TG_OP = 'UPDATE'
       AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id
       AND NOT (NEW.role = 'OWNER' AND OLD.role IS DISTINCT FROM 'OWNER') THEN
        RETURN NEW;
    END IF;

    SELECT s.last_status
      INTO v_last_status
      FROM group_service.account_lifecycle_state AS s
     WHERE s.user_id = NEW.user_id
       FOR SHARE;

    IF v_last_status = 'DELETED' THEN
        RAISE EXCEPTION 'ACCOUNT_DELETED' USING ERRCODE = 'CU403';
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION group_service.guard_deleted_account_membership()
    FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS guard_deleted_account_membership ON group_service.group_members;
CREATE TRIGGER guard_deleted_account_membership
    BEFORE INSERT OR UPDATE OF user_id, role ON group_service.group_members
    FOR EACH ROW EXECUTE FUNCTION group_service.guard_deleted_account_membership();

-- Extend record_account_lifecycle_event to snapshot current memberships ONLY on
-- non-stale DELETED events while holding FOR UPDATE on account_lifecycle_state.
-- Does NOT lock groups or delete group_members here (avoids lock-order deadlocks
-- with leave_group / remove_group_member / transfer_group_ownership).
CREATE OR REPLACE FUNCTION group_service.record_account_lifecycle_event(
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
    v_existing group_service.account_lifecycle_events%ROWTYPE;
    v_state group_service.account_lifecycle_state%ROWTYPE;
    v_existed boolean := false;
    v_stale boolean := false;
    v_inserted_id uuid;
    v_member_jobs integer := 0;
    v_owner_jobs integer := 0;
    v_cleanup_status text := 'NOT_REQUIRED';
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

    -- Serialize concurrent transitions per user.
    INSERT INTO group_service.account_lifecycle_state (user_id, last_version, last_status, updated_at)
    VALUES (p_user_id, p_account_version, p_status, now())
    ON CONFLICT (user_id) DO NOTHING;

    SELECT *
      INTO v_state
      FROM group_service.account_lifecycle_state
     WHERE user_id = p_user_id
       FOR UPDATE;

    SELECT *
      INTO v_existing
      FROM group_service.account_lifecycle_events
     WHERE event_id = p_event_id
       FOR UPDATE;

    IF FOUND THEN
        v_existed := true;
        v_stale := p_account_version < v_state.last_version;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'user_id', v_existing.user_id,
            'account_version', v_existing.account_version,
            'status', v_existing.status,
            'occurred_at', v_existing.occurred_at,
            'eviction_status', v_existing.eviction_status,
            'eviction_attempts', v_existing.eviction_attempts,
            'last_error_code', v_existing.last_error_code,
            'membership_cleanup_status', v_existing.membership_cleanup_status,
            'existed', v_existed,
            'stale', v_stale
        );
    END IF;

    v_stale := p_account_version < v_state.last_version;
    IF NOT v_stale AND p_account_version >= v_state.last_version THEN
        UPDATE group_service.account_lifecycle_state
           SET last_version = p_account_version,
               last_status = p_status,
               updated_at = now()
         WHERE user_id = p_user_id;
    END IF;

    INSERT INTO group_service.account_lifecycle_events (
        event_id, user_id, account_version, status, occurred_at,
        eviction_status, membership_cleanup_status, next_retry_at
    )
    VALUES (
        p_event_id, p_user_id, p_account_version, p_status, p_occurred_at,
        'PENDING', 'NOT_REQUIRED', now()
    )
    RETURNING event_id INTO v_inserted_id;

    -- Snapshot memberships strictly for non-stale DELETED events.
    IF NOT v_stale AND p_status = 'DELETED' THEN
        INSERT INTO group_service.account_lifecycle_membership_jobs (
            event_id, user_id, group_id, membership_id, role_at_event, status, processed_at
        )
        SELECT
            v_inserted_id,
            gm.user_id,
            gm.group_id,
            gm.id,
            gm.role,
            CASE WHEN gm.role = 'OWNER' THEN 'OWNER_PROTECTED' ELSE 'PENDING' END,
            CASE WHEN gm.role = 'OWNER' THEN now() ELSE NULL END
          FROM group_service.group_members AS gm
         WHERE gm.user_id = p_user_id
        ON CONFLICT (event_id, membership_id) DO NOTHING;

        SELECT
            count(*) FILTER (WHERE status = 'PENDING')::integer,
            count(*) FILTER (WHERE status = 'OWNER_PROTECTED')::integer
          INTO v_member_jobs, v_owner_jobs
          FROM group_service.account_lifecycle_membership_jobs
         WHERE event_id = v_inserted_id;

        IF v_member_jobs > 0 THEN
            v_cleanup_status := 'PENDING';
        ELSIF v_owner_jobs > 0 THEN
            v_cleanup_status := 'REVIEW_REQUIRED';
        ELSE
            v_cleanup_status := 'COMPLETED';
        END IF;

        UPDATE group_service.account_lifecycle_events
           SET membership_cleanup_status = v_cleanup_status
         WHERE event_id = v_inserted_id;
    END IF;

    SELECT *
      INTO v_existing
      FROM group_service.account_lifecycle_events
     WHERE event_id = v_inserted_id;

    RETURN jsonb_build_object(
        'event_id', v_existing.event_id,
        'user_id', v_existing.user_id,
        'account_version', v_existing.account_version,
        'status', v_existing.status,
        'occurred_at', v_existing.occurred_at,
        'eviction_status', v_existing.eviction_status,
        'eviction_attempts', v_existing.eviction_attempts,
        'last_error_code', v_existing.last_error_code,
        'membership_cleanup_status', v_existing.membership_cleanup_status,
        'existed', false,
        'stale', v_stale
    );
END;
$$;

-- Processes snapshotted membership cleanup jobs for one non-stale DELETED event.
-- Safe under concurrent workers (FOR UPDATE SKIP LOCKED), retries, and ownership
-- races. Never deletes OWNER rows and never touches newer membership generations.
CREATE OR REPLACE FUNCTION group_service.process_deleted_user_memberships(
    p_event_id uuid,
    p_limit integer DEFAULT 100
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_event group_service.account_lifecycle_events%ROWTYPE;
    v_state group_service.account_lifecycle_state%ROWTYPE;
    v_job group_service.account_lifecycle_membership_jobs%ROWTYPE;
    v_current_role text;
    v_deleted_id uuid;
    v_outbox_id uuid;
    v_bounded_limit integer;
    v_removed integer := 0;
    v_skipped integer := 0;
    v_owner_protected integer := 0;
    v_failed integer := 0;
    v_remaining_pending integer := 0;
    v_total_owner_protected integer := 0;
    v_final_status text;
BEGIN
    IF p_event_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_LIFECYCLE_ID';
    END IF;
    v_bounded_limit := greatest(1, least(coalesce(p_limit, 100), 500));

    SELECT *
      INTO v_event
      FROM group_service.account_lifecycle_events
     WHERE event_id = p_event_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'LIFECYCLE_EVENT_NOT_FOUND';
    END IF;

    IF v_event.status <> 'DELETED' THEN
        RETURN jsonb_build_object(
            'event_id', p_event_id,
            'membership_cleanup_status', v_event.membership_cleanup_status,
            'removed_count', 0,
            'skipped_count', 0,
            'owner_protected_count', 0,
            'pending_count', 0,
            'failed_count', 0
        );
    END IF;

    -- Re-verify current account lifecycle state (FOR SHARE only; avoids deadlock).
    SELECT *
      INTO v_state
      FROM group_service.account_lifecycle_state
     WHERE user_id = v_event.user_id
       FOR SHARE;

    IF NOT FOUND OR v_state.last_status <> 'DELETED' OR v_event.account_version < v_state.last_version THEN
        RETURN jsonb_build_object(
            'event_id', p_event_id,
            'membership_cleanup_status', v_event.membership_cleanup_status,
            'removed_count', 0,
            'skipped_count', 0,
            'owner_protected_count', 0,
            'pending_count', 0,
            'failed_count', 0,
            'stale', true
        );
    END IF;

    FOR v_job IN
        SELECT *
          FROM group_service.account_lifecycle_membership_jobs
         WHERE event_id = p_event_id
           AND status IN ('PENDING', 'FAILED')
         ORDER BY group_id, membership_id
         LIMIT v_bounded_limit
         FOR UPDATE SKIP LOCKED
    LOOP
        BEGIN
            v_current_role := NULL;
            v_deleted_id := NULL;
            v_outbox_id := NULL;

            SELECT gm.role
              INTO v_current_role
              FROM group_service.group_members AS gm
             WHERE gm.id = v_job.membership_id
               AND gm.user_id = v_job.user_id
               AND gm.group_id = v_job.group_id
               FOR UPDATE;

            IF NOT FOUND THEN
                UPDATE group_service.account_lifecycle_membership_jobs
                   SET status = 'SKIPPED_NOT_FOUND',
                       attempts = attempts + 1,
                       last_error_code = NULL,
                       processed_at = now()
                 WHERE id = v_job.id;
                v_skipped := v_skipped + 1;
            ELSIF v_current_role = 'OWNER' THEN
                UPDATE group_service.account_lifecycle_membership_jobs
                   SET status = 'OWNER_PROTECTED',
                       attempts = attempts + 1,
                       last_error_code = 'owner_transfer_required',
                       processed_at = now()
                 WHERE id = v_job.id;
                v_owner_protected := v_owner_protected + 1;
            ELSE
                -- Deleting triggers queue_location_member atomically -> location_cleanup_outbox.
                DELETE FROM group_service.group_members AS gm
                 WHERE gm.id = v_job.membership_id
                   AND gm.user_id = v_job.user_id
                   AND gm.group_id = v_job.group_id
                   AND gm.role = 'MEMBER'
                RETURNING gm.id INTO v_deleted_id;

                IF v_deleted_id IS NULL THEN
                    UPDATE group_service.account_lifecycle_membership_jobs
                       SET status = 'SKIPPED_NOT_FOUND',
                           attempts = attempts + 1,
                           last_error_code = NULL,
                           processed_at = now()
                     WHERE id = v_job.id;
                    v_skipped := v_skipped + 1;
                ELSE
                    SELECT o.id
                      INTO v_outbox_id
                      FROM group_service.location_cleanup_outbox AS o
                     WHERE o.operation = 'StopMemberLocation'
                       AND o.group_id = v_job.group_id
                       AND o.user_id = v_job.user_id
                       AND o.membership_id = v_job.membership_id
                     ORDER BY o.created_at DESC
                     LIMIT 1;

                    UPDATE group_service.account_lifecycle_membership_jobs
                       SET status = 'REMOVED',
                           attempts = attempts + 1,
                           last_error_code = NULL,
                           location_outbox_id = v_outbox_id,
                           processed_at = now()
                     WHERE id = v_job.id;
                    v_removed := v_removed + 1;
                END IF;
            END IF;
        EXCEPTION WHEN OTHERS THEN
            UPDATE group_service.account_lifecycle_membership_jobs
               SET status = 'FAILED',
                   attempts = attempts + 1,
                   last_error_code = left(coalesce(SQLSTATE, 'ERROR'), 32)
             WHERE id = v_job.id;
            v_failed := v_failed + 1;
        END;
    END LOOP;

    SELECT
        count(*) FILTER (WHERE status IN ('PENDING', 'FAILED'))::integer,
        count(*) FILTER (WHERE status = 'OWNER_PROTECTED')::integer
      INTO v_remaining_pending, v_total_owner_protected
      FROM group_service.account_lifecycle_membership_jobs
     WHERE event_id = p_event_id;

    IF v_remaining_pending > 0 THEN
        v_final_status := 'PENDING';
    ELSIF v_total_owner_protected > 0 THEN
        v_final_status := 'REVIEW_REQUIRED';
    ELSE
        v_final_status := 'COMPLETED';
    END IF;

    UPDATE group_service.account_lifecycle_events
       SET membership_cleanup_status = v_final_status
     WHERE event_id = p_event_id;

    RETURN jsonb_build_object(
        'event_id', p_event_id,
        'membership_cleanup_status', v_final_status,
        'removed_count', v_removed,
        'skipped_count', v_skipped,
        'owner_protected_count', v_owner_protected,
        'pending_count', v_remaining_pending,
        'failed_count', v_failed
    );
END;
$$;

REVOKE ALL ON FUNCTION
    group_service.record_account_lifecycle_event(uuid, uuid, bigint, text, timestamptz),
    group_service.process_deleted_user_memberships(uuid, integer)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
    group_service.record_account_lifecycle_event(uuid, uuid, bigint, text, timestamptz),
    group_service.process_deleted_user_memberships(uuid, integer)
    TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
