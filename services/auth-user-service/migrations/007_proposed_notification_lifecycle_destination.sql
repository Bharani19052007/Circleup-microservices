-- Phase 13.1 (CU-82/Security): Additive Auth migration 007 registering 'notification' lifecycle destination.
-- Requires Auth 003, 005, and 006. Keeps 'notification' DISABLED by default and preserves all existing
-- destinations (group, messaging, location, expense, payment) and lease_token fencing.
-- LOCAL MIGRATION ONLY - DO NOT APPLY TO SHARED SUPABASE WITHOUT DB-OWNER APPROVAL.

BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtextextended('circleup.notification.public',0));

ALTER TABLE public.account_lifecycle_destinations
    DROP CONSTRAINT IF EXISTS account_lifecycle_destinations_destination_check,
    ADD CONSTRAINT account_lifecycle_destinations_destination_check
        CHECK (destination IN ('group', 'messaging', 'location', 'expense', 'payment', 'notification'));

ALTER TABLE public.account_lifecycle_deliveries
    DROP CONSTRAINT IF EXISTS account_lifecycle_deliveries_destination_check,
    ADD CONSTRAINT account_lifecycle_deliveries_destination_check
        CHECK (destination IN ('group', 'messaging', 'location', 'expense', 'payment', 'notification'));

INSERT INTO public.account_lifecycle_destinations (destination, enabled)
VALUES ('notification', false)
ON CONFLICT DO NOTHING;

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
    IF p_destination NOT IN ('group', 'messaging', 'location', 'expense', 'payment', 'notification') THEN
        RAISE EXCEPTION 'INVALID_DESTINATION';
    END IF;

    RETURN QUERY
    WITH picked AS (
        SELECT d.event_id, d.destination
          FROM public.account_lifecycle_deliveries AS d
          INNER JOIN public.account_lifecycle_outbox AS o ON o.event_id = d.event_id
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
      INNER JOIN public.account_lifecycle_outbox AS o ON o.event_id = picked.event_id
     WHERE d.event_id = picked.event_id
       AND d.destination = picked.destination
    RETURNING o.event_id, o.user_id, o.account_version, o.status, o.occurred_at, d.destination, d.attempts, d.lease_token;
END;
$$;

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
    IF p_destination NOT IN ('group', 'messaging', 'location', 'expense', 'payment', 'notification') THEN
        RAISE EXCEPTION 'INVALID_DESTINATION';
    END IF;

    PERFORM 1 FROM public.account_lifecycle_outbox WHERE event_id = p_event_id FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;

    UPDATE public.account_lifecycle_deliveries
       SET delivery_status = 'DELIVERED',
           delivered_at = now(),
           leased_until = NULL,
           lease_token = NULL,
           last_error_code = NULL
     WHERE event_id = p_event_id
       AND destination = p_destination
       AND delivery_status = 'PENDING'
       AND lease_token = p_lease_token AND leased_until > now();
    IF NOT FOUND THEN RETURN false; END IF;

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
    IF p_destination NOT IN ('group', 'messaging', 'location', 'expense', 'payment', 'notification') THEN
        RAISE EXCEPTION 'INVALID_DESTINATION';
    END IF;

    PERFORM 1 FROM public.account_lifecycle_outbox WHERE event_id = p_event_id FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;

    UPDATE public.account_lifecycle_deliveries
       SET leased_until = NULL,
           lease_token = NULL,
           delivery_status = CASE WHEN COALESCE(p_terminal, false) THEN 'FAILED' ELSE 'PENDING' END,
           next_retry_at = now() + make_interval(secs => v_backoff),
           last_error_code = left(COALESCE(p_error_code, 'DELIVERY_FAILED'), 64)
     WHERE event_id = p_event_id
       AND destination = p_destination
       AND delivery_status = 'PENDING'
       AND lease_token = p_lease_token AND leased_until > now();
    IF NOT FOUND THEN RETURN false; END IF;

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

COMMIT;
