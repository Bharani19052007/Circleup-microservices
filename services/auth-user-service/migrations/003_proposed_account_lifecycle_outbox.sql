-- PROPOSED ONLY — DO NOT APPLY TO SHARED SUPABASE WITHOUT EXPLICIT APPROVAL.
-- Transactional Auth account lifecycle outbox with independent per-destination
-- delivery tracking for Group, Messaging, and (optional) Location.
-- Depends on: public.profiles (Auth migrations 001 and 002 applied).
-- Purpose: Atomically enqueue ACTIVE / SUSPENDED / DELETED transitions in the exact
-- PostgreSQL transaction that updates or deletes public.profiles (including GoTrue
-- cascade deletes from auth.users). Each enabled destination receives its own
-- independent delivery row so Group succeeding while Messaging fails NEVER marks
-- the event fully delivered.
--
-- Pre-deployment prerequisites:
-- 1. Confirm Group migration 017_proposed_account_lifecycle.sql is applied and Group
--    accepts NotifyAccountLifecycle from auth-user-service over TLS.
-- 2. Confirm Messaging migration 004_proposed_account_lifecycle.sql is applied and
--    Messaging accepts NotifyAccountLifecycle when the 'messaging' destination is enabled.
-- 3. Confirm AUTH_TO_GROUP_GRPC_KEY and AUTH_TO_MESSAGING_GRPC_KEY are distinct.
-- 4. Take schema/trigger backup of public.profiles before applying.
-- 5. Enable AUTH_LIFECYCLE_OUTBOX_ENABLED=true only after migration verification.
--
-- Limitations:
-- - Asynchronous delivery still has a pre-notification blind window between commit
--   and downstream eviction; Group/Messaging independently verify Auth CheckUserStatus.
-- - 'location' defaults to enabled=false (StopUserLocationSharing lacks event_id/version
--   idempotency in location.proto and must never run for ACTIVE restoration).
--
-- Rollback SQL (manual, run only if aborting deployment; drops pending outbox rows):
--   BEGIN;
--   DROP TRIGGER IF EXISTS trg_99_profiles_lifecycle_status ON public.profiles;
--   DROP TRIGGER IF EXISTS trg_99_profiles_lifecycle_delete ON public.profiles;
--   DROP FUNCTION IF EXISTS public.tg_enqueue_profile_lifecycle_status();
--   DROP FUNCTION IF EXISTS public.tg_enqueue_profile_lifecycle_delete();
--   DROP FUNCTION IF EXISTS public.enqueue_account_lifecycle_event(uuid, text, timestamptz);
--   DROP FUNCTION IF EXISTS public.claim_account_lifecycle_deliveries(text, integer, integer);
--   DROP FUNCTION IF EXISTS public.mark_account_lifecycle_delivery_succeeded(uuid, text, uuid);
--   DROP FUNCTION IF EXISTS public.mark_account_lifecycle_delivery_failed(uuid, text, text, integer, boolean, uuid);
--   DROP FUNCTION IF EXISTS public.claim_account_lifecycle_outbox(integer, integer);
--   DROP FUNCTION IF EXISTS public.mark_account_lifecycle_delivered(uuid);
--   DROP FUNCTION IF EXISTS public.mark_account_lifecycle_failed(uuid, text, integer);
--   DROP TABLE IF EXISTS public.account_lifecycle_deliveries;
--   DROP TABLE IF EXISTS public.account_lifecycle_destinations;
--   DROP TABLE IF EXISTS public.account_lifecycle_outbox;
--   DROP TABLE IF EXISTS public.account_lifecycle_state;
--   COMMIT;

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.account_lifecycle_state (
    user_id uuid PRIMARY KEY,
    account_version bigint NOT NULL CHECK (account_version >= 1),
    last_status text NOT NULL CHECK (last_status IN ('ACTIVE', 'SUSPENDED', 'DELETED')),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.account_lifecycle_destinations (
    destination text PRIMARY KEY CHECK (destination IN ('group', 'messaging', 'location')),
    enabled boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.account_lifecycle_destinations (destination, enabled)
VALUES
    ('group', true),
    ('messaging', true),
    ('location', false)
ON CONFLICT (destination) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.account_lifecycle_outbox (
    event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    account_version bigint NOT NULL CHECK (account_version >= 1),
    status text NOT NULL CHECK (status IN ('ACTIVE', 'SUSPENDED', 'DELETED')),
    occurred_at timestamptz NOT NULL DEFAULT now(),
    delivery_status text NOT NULL DEFAULT 'PENDING' CHECK (delivery_status IN ('PENDING', 'DELIVERED', 'FAILED')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_retry_at timestamptz NOT NULL DEFAULT now(),
    leased_until timestamptz,
    lease_token uuid,
    last_error_code text,
    created_at timestamptz NOT NULL DEFAULT now(),
    delivered_at timestamptz,
    CONSTRAINT uq_auth_lifecycle_user_version UNIQUE (user_id, account_version)
);

CREATE TABLE IF NOT EXISTS public.account_lifecycle_deliveries (
    event_id uuid NOT NULL REFERENCES public.account_lifecycle_outbox(event_id) ON DELETE CASCADE,
    destination text NOT NULL CHECK (destination IN ('group', 'messaging', 'location')),
    delivery_status text NOT NULL DEFAULT 'PENDING' CHECK (delivery_status IN ('PENDING', 'DELIVERED', 'FAILED')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_retry_at timestamptz NOT NULL DEFAULT now(),
    leased_until timestamptz,
    lease_token uuid,
    last_error_code text,
    delivered_at timestamptz,
    PRIMARY KEY (event_id, destination)
);

CREATE INDEX IF NOT EXISTS idx_auth_lifecycle_outbox_pending
    ON public.account_lifecycle_outbox (next_retry_at, created_at)
    WHERE delivery_status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_auth_lifecycle_deliveries_pending
    ON public.account_lifecycle_deliveries (destination, next_retry_at, event_id)
    WHERE delivery_status = 'PENDING';

ALTER TABLE public.account_lifecycle_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_lifecycle_destinations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_lifecycle_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_lifecycle_deliveries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON
    public.account_lifecycle_state,
    public.account_lifecycle_destinations,
    public.account_lifecycle_outbox,
    public.account_lifecycle_deliveries
    FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON
    public.account_lifecycle_state,
    public.account_lifecycle_destinations,
    public.account_lifecycle_outbox,
    public.account_lifecycle_deliveries
    TO service_role;

-- SECURITY DEFINER so GoTrue cascade deletes (running as supabase_auth_admin)
-- can atomically record DELETED events with monotonic versioning and fan out
-- one independent delivery row per enabled destination.
CREATE OR REPLACE FUNCTION public.enqueue_account_lifecycle_event(
    p_user_id uuid,
    p_status text,
    p_occurred_at timestamptz DEFAULT now()
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_event_id uuid;
    v_version bigint;
BEGIN
    IF p_user_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_USER_ID';
    END IF;
    IF p_status NOT IN ('ACTIVE', 'SUSPENDED', 'DELETED') THEN
        RAISE EXCEPTION 'INVALID_LIFECYCLE_STATUS';
    END IF;

    INSERT INTO public.account_lifecycle_state (user_id, account_version, last_status, updated_at)
    VALUES (p_user_id, 1, p_status, now())
    ON CONFLICT (user_id) DO UPDATE
        SET account_version = public.account_lifecycle_state.account_version + 1,
            last_status = EXCLUDED.last_status,
            updated_at = now()
    RETURNING account_version INTO v_version;

    INSERT INTO public.account_lifecycle_outbox (
        user_id, account_version, status, occurred_at, delivery_status, next_retry_at
    )
    VALUES (
        p_user_id, v_version, p_status, COALESCE(p_occurred_at, now()), 'PENDING', now()
    )
    RETURNING event_id INTO v_event_id;

    INSERT INTO public.account_lifecycle_deliveries (
        event_id, destination, delivery_status, next_retry_at
    )
    SELECT v_event_id, d.destination, 'PENDING', now()
      FROM public.account_lifecycle_destinations AS d
     WHERE d.enabled = true;

    -- Keep at least one child row when no destination was enabled yet? No: if all
    -- destinations are explicitly disabled, mark parent delivered immediately to avoid orphan loops.
    IF NOT FOUND THEN
        UPDATE public.account_lifecycle_outbox
           SET delivery_status = 'DELIVERED',
               delivered_at = now()
         WHERE event_id = v_event_id;
    END IF;

    RETURN v_event_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.tg_enqueue_profile_lifecycle_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
        PERFORM public.enqueue_account_lifecycle_event(
            NEW.id,
            CASE WHEN NEW.status = 'suspended' THEN 'SUSPENDED' ELSE 'ACTIVE' END,
            COALESCE(CASE WHEN NEW.status = 'suspended' THEN NEW.suspended_at END, now())
        );
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.tg_enqueue_profile_lifecycle_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    PERFORM public.enqueue_account_lifecycle_event(OLD.id, 'DELETED', now());
    RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_99_profiles_lifecycle_status ON public.profiles;
CREATE TRIGGER trg_99_profiles_lifecycle_status
    AFTER UPDATE OF status ON public.profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.tg_enqueue_profile_lifecycle_status();

DROP TRIGGER IF EXISTS trg_99_profiles_lifecycle_delete ON public.profiles;
CREATE TRIGGER trg_99_profiles_lifecycle_delete
    AFTER DELETE ON public.profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.tg_enqueue_profile_lifecycle_delete();

-- Preferred per-destination durable claim with SKIP LOCKED and expired-lease recovery.
CREATE OR REPLACE FUNCTION public.claim_account_lifecycle_deliveries(
    p_destination text,
    p_limit integer DEFAULT 25,
    p_lease_seconds integer DEFAULT 30
)
RETURNS TABLE (
    event_id uuid,
    user_id uuid,
    account_version bigint,
    status text,
    occurred_at timestamptz,
    destination text,
    attempts integer,
    lease_token uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_limit integer := GREATEST(1, LEAST(COALESCE(p_limit, 25), 100));
    v_lease integer := GREATEST(5, LEAST(COALESCE(p_lease_seconds, 30), 300));
BEGIN
    IF p_destination NOT IN ('group', 'messaging', 'location') THEN
        RAISE EXCEPTION 'INVALID_DESTINATION';
    END IF;

    RETURN QUERY
    WITH picked AS (
        SELECT d.event_id, d.destination
          FROM public.account_lifecycle_deliveries AS d
          INNER JOIN public.account_lifecycle_outbox AS o
                  ON o.event_id = d.event_id
         WHERE d.destination = p_destination
           AND d.delivery_status = 'PENDING'
           AND d.next_retry_at <= now()
           AND (d.leased_until IS NULL OR d.leased_until <= now())
         ORDER BY o.created_at, o.event_id
         LIMIT v_limit
         FOR UPDATE OF d SKIP LOCKED
    )
    UPDATE public.account_lifecycle_deliveries AS d
       SET leased_until = now() + make_interval(secs => v_lease),
           lease_token = gen_random_uuid(),
           attempts = d.attempts + 1
      FROM picked
      INNER JOIN public.account_lifecycle_outbox AS o
              ON o.event_id = picked.event_id
     WHERE d.event_id = picked.event_id
       AND d.destination = picked.destination
    RETURNING o.event_id, o.user_id, o.account_version, o.status, o.occurred_at, d.destination, d.attempts, d.lease_token;
END;
$$;

-- Atomically marks one destination DELIVERED and recomputes parent status under row lock
-- so partial failures (e.g., Group DELIVERED, Messaging PENDING) never finalize the parent early.
-- Enforces lease_token fencing so stale lease holders cannot overwrite a newer worker's claim.
CREATE OR REPLACE FUNCTION public.mark_account_lifecycle_delivery_succeeded(
    p_event_id uuid,
    p_destination text,
    p_lease_token uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_pending integer;
    v_failed integer;
BEGIN
    IF p_destination NOT IN ('group', 'messaging', 'location') THEN
        RAISE EXCEPTION 'INVALID_DESTINATION';
    END IF;

    PERFORM 1
      FROM public.account_lifecycle_outbox
     WHERE event_id = p_event_id
       FOR UPDATE;
    IF NOT FOUND THEN
        RETURN false;
    END IF;

    UPDATE public.account_lifecycle_deliveries
       SET delivery_status = 'DELIVERED',
           delivered_at = now(),
           leased_until = NULL,
           lease_token = NULL,
           last_error_code = NULL
     WHERE event_id = p_event_id
       AND destination = p_destination
       AND delivery_status = 'PENDING'
       AND (p_lease_token IS NULL OR lease_token = p_lease_token);
    IF NOT FOUND THEN
        RETURN false;
    END IF;

    SELECT
        count(*) FILTER (WHERE delivery_status = 'PENDING'),
        count(*) FILTER (WHERE delivery_status = 'FAILED')
      INTO v_pending, v_failed
      FROM public.account_lifecycle_deliveries
     WHERE event_id = p_event_id;

    IF v_pending = 0 THEN
        UPDATE public.account_lifecycle_outbox
           SET delivery_status = CASE WHEN v_failed > 0 THEN 'FAILED' ELSE 'DELIVERED' END,
               delivered_at = CASE WHEN v_failed = 0 THEN now() ELSE delivered_at END,
               leased_until = NULL,
               lease_token = NULL,
               last_error_code = CASE WHEN v_failed = 0 THEN NULL ELSE last_error_code END
         WHERE event_id = p_event_id;
    END IF;

    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_account_lifecycle_delivery_failed(
    p_event_id uuid,
    p_destination text,
    p_error_code text,
    p_backoff_seconds integer DEFAULT 5,
    p_terminal boolean DEFAULT false,
    p_lease_token uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_backoff integer := GREATEST(1, LEAST(COALESCE(p_backoff_seconds, 5), 3600));
    v_pending integer;
BEGIN
    IF p_destination NOT IN ('group', 'messaging', 'location') THEN
        RAISE EXCEPTION 'INVALID_DESTINATION';
    END IF;

    PERFORM 1
      FROM public.account_lifecycle_outbox
     WHERE event_id = p_event_id
       FOR UPDATE;
    IF NOT FOUND THEN
        RETURN false;
    END IF;

    UPDATE public.account_lifecycle_deliveries
       SET leased_until = NULL,
           lease_token = NULL,
           delivery_status = CASE WHEN COALESCE(p_terminal, false) THEN 'FAILED' ELSE 'PENDING' END,
           next_retry_at = now() + make_interval(secs => v_backoff),
           last_error_code = left(COALESCE(p_error_code, 'DELIVERY_FAILED'), 64)
     WHERE event_id = p_event_id
       AND destination = p_destination
       AND delivery_status = 'PENDING'
       AND (p_lease_token IS NULL OR lease_token = p_lease_token);
    IF NOT FOUND THEN
        RETURN false;
    END IF;

    IF COALESCE(p_terminal, false) THEN
        SELECT count(*) FILTER (WHERE delivery_status = 'PENDING')
          INTO v_pending
          FROM public.account_lifecycle_deliveries
         WHERE event_id = p_event_id;

        IF v_pending = 0 THEN
            UPDATE public.account_lifecycle_outbox
               SET delivery_status = 'FAILED',
                   leased_until = NULL,
                   lease_token = NULL,
                   last_error_code = left(COALESCE(p_error_code, 'DELIVERY_FAILED'), 64)
             WHERE event_id = p_event_id;
        END IF;
    END IF;

    RETURN true;
END;
$$;

-- Legacy single-destination helpers retained strictly for backwards compatibility with older callers.
CREATE OR REPLACE FUNCTION public.claim_account_lifecycle_outbox(
    p_limit integer DEFAULT 25,
    p_lease_seconds integer DEFAULT 30
)
RETURNS TABLE (
    event_id uuid,
    user_id uuid,
    account_version bigint,
    status text,
    occurred_at timestamptz,
    attempts integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_limit integer := GREATEST(1, LEAST(COALESCE(p_limit, 25), 100));
    v_lease integer := GREATEST(5, LEAST(COALESCE(p_lease_seconds, 30), 300));
BEGIN
    RETURN QUERY
    WITH picked AS (
        SELECT o.event_id
          FROM public.account_lifecycle_outbox AS o
         WHERE o.delivery_status = 'PENDING'
           AND o.next_retry_at <= now()
           AND (o.leased_until IS NULL OR o.leased_until <= now())
         ORDER BY o.created_at, o.event_id
         LIMIT v_limit
         FOR UPDATE SKIP LOCKED
    )
    UPDATE public.account_lifecycle_outbox AS o
       SET leased_until = now() + make_interval(secs => v_lease),
           attempts = o.attempts + 1
      FROM picked
     WHERE o.event_id = picked.event_id
    RETURNING o.event_id, o.user_id, o.account_version, o.status, o.occurred_at, o.attempts;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_account_lifecycle_delivered(p_event_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    -- Refuse to finalize parent while any child delivery row remains un-delivered.
    IF EXISTS (
        SELECT 1
          FROM public.account_lifecycle_deliveries
         WHERE event_id = p_event_id
           AND delivery_status <> 'DELIVERED'
    ) THEN
        RETURN false;
    END IF;

    UPDATE public.account_lifecycle_outbox
       SET delivery_status = 'DELIVERED',
           delivered_at = now(),
           leased_until = NULL,
           last_error_code = NULL
     WHERE event_id = p_event_id
       AND delivery_status = 'PENDING';
    RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_account_lifecycle_failed(
    p_event_id uuid,
    p_error_code text,
    p_backoff_seconds integer DEFAULT 5
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_backoff integer := GREATEST(1, LEAST(COALESCE(p_backoff_seconds, 5), 3600));
BEGIN
    UPDATE public.account_lifecycle_outbox
       SET leased_until = NULL,
           next_retry_at = now() + make_interval(secs => v_backoff),
           last_error_code = left(COALESCE(p_error_code, 'DELIVERY_FAILED'), 64)
     WHERE event_id = p_event_id
       AND delivery_status = 'PENDING';
    RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_account_lifecycle_event(uuid, text, timestamptz)
    FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.tg_enqueue_profile_lifecycle_status()
    FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.tg_enqueue_profile_lifecycle_delete()
    FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.claim_account_lifecycle_deliveries(text, integer, integer)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_account_lifecycle_deliveries(text, integer, integer)
    TO service_role;

REVOKE ALL ON FUNCTION public.mark_account_lifecycle_delivery_succeeded(uuid, text, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_account_lifecycle_delivery_succeeded(uuid, text, uuid)
    TO service_role;

REVOKE ALL ON FUNCTION public.mark_account_lifecycle_delivery_failed(uuid, text, text, integer, boolean, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_account_lifecycle_delivery_failed(uuid, text, text, integer, boolean, uuid)
    TO service_role;

REVOKE ALL ON FUNCTION public.claim_account_lifecycle_outbox(integer, integer)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_account_lifecycle_outbox(integer, integer)
    TO service_role;

REVOKE ALL ON FUNCTION public.mark_account_lifecycle_delivered(uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_account_lifecycle_delivered(uuid)
    TO service_role;

REVOKE ALL ON FUNCTION public.mark_account_lifecycle_failed(uuid, text, integer)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_account_lifecycle_failed(uuid, text, integer)
    TO service_role;

COMMIT;
