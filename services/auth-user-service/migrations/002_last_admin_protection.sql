BEGIN;

-- Statement-level advisory lock acquired BEFORE row locks to prevent ABBA deadlocks
-- between direct UPDATE/DELETE (including Auth cascade deletes) and guarded RPCs.
CREATE OR REPLACE FUNCTION public.acquire_profiles_admin_lock()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('circleup_public_profiles_admin_guard'));
    RETURN NULL;
END;
$$;

-- Pre-check RPC called before external Location Service cleanup.
CREATE OR REPLACE FUNCTION public.assert_admin_action_allowed(
    p_target_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_target_role text;
    v_target_status text;
    v_other_active_admins integer;
BEGIN
    IF p_target_user_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_USER_ID';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('circleup_public_profiles_admin_guard'));

    SELECT p.role, p.status
      INTO v_target_role, v_target_status
      FROM public.profiles AS p
     WHERE p.id = p_target_user_id
       FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'USER_NOT_FOUND';
    END IF;

    IF v_target_role = 'admin' AND v_target_status = 'active' THEN
        SELECT COUNT(*)
          INTO v_other_active_admins
          FROM public.profiles AS p
         WHERE p.role = 'admin'
           AND p.status = 'active'
           AND p.id <> p_target_user_id;

        IF v_other_active_admins = 0 THEN
            RAISE EXCEPTION 'LAST_ADMIN_LOCKOUT';
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'allowed', true,
        'target_user_id', p_target_user_id,
        'role', v_target_role,
        'status', v_target_status
    );
END;
$$;

-- Transactional profile suspension RPC that atomically re-verifies the last-admin rule.
CREATE OR REPLACE FUNCTION public.suspend_profile_guarded(
    p_target_user_id uuid,
    p_suspended_at timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_target_role text;
    v_target_status text;
    v_effective_suspended_at timestamptz;
    v_other_active_admins integer;
    v_updated public.profiles%ROWTYPE;
BEGIN
    IF p_target_user_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_USER_ID';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('circleup_public_profiles_admin_guard'));

    SELECT p.role, p.status, p.suspended_at
      INTO v_target_role, v_target_status, v_effective_suspended_at
      FROM public.profiles AS p
     WHERE p.id = p_target_user_id
       FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'USER_NOT_FOUND';
    END IF;

    IF v_target_role = 'admin' AND v_target_status = 'active' THEN
        SELECT COUNT(*)
          INTO v_other_active_admins
          FROM public.profiles AS p
         WHERE p.role = 'admin'
           AND p.status = 'active'
           AND p.id <> p_target_user_id;

        IF v_other_active_admins = 0 THEN
            RAISE EXCEPTION 'LAST_ADMIN_LOCKOUT';
        END IF;
    END IF;

    IF v_target_status <> 'suspended' OR v_effective_suspended_at IS NULL THEN
        v_effective_suspended_at := COALESCE(p_suspended_at, now());
    END IF;

    UPDATE public.profiles AS p
       SET status = 'suspended',
           suspended_at = v_effective_suspended_at
     WHERE p.id = p_target_user_id
     RETURNING * INTO v_updated;

    RETURN jsonb_build_object(
        'id', v_updated.id,
        'status', v_updated.status,
        'suspended_at', v_updated.suspended_at
    );
END;
$$;

-- Row-level enforcement executed after trg_01_acquire_profiles_admin_lock holds the advisory lock.
-- SECURITY DEFINER (owned by postgres with BYPASSRLS) ensures visibility of all admin rows
-- even when triggered via GoTrue cascade deletion running as supabase_auth_admin.
CREATE OR REPLACE FUNCTION public.prevent_last_active_admin_loss()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_other_active_admins integer;
BEGIN
    IF OLD.role = 'admin' AND OLD.status = 'active' THEN
        IF TG_OP = 'DELETE' OR NEW.status IS DISTINCT FROM 'active' OR NEW.role IS DISTINCT FROM 'admin' THEN
            SELECT COUNT(*)
              INTO v_other_active_admins
              FROM public.profiles AS p
             WHERE p.role = 'admin'
               AND p.status = 'active'
               AND p.id <> OLD.id;

            IF v_other_active_admins = 0 THEN
                RAISE EXCEPTION 'LAST_ADMIN_LOCKOUT';
            END IF;
        END IF;
    END IF;

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_last_active_admin_loss ON public.profiles;
DROP TRIGGER IF EXISTS trg_01_acquire_profiles_admin_lock ON public.profiles;
CREATE TRIGGER trg_01_acquire_profiles_admin_lock
    BEFORE UPDATE OF role, status OR DELETE ON public.profiles
    FOR EACH STATEMENT
    EXECUTE FUNCTION public.acquire_profiles_admin_lock();

DROP TRIGGER IF EXISTS trg_02_prevent_last_active_admin_loss ON public.profiles;
CREATE TRIGGER trg_02_prevent_last_active_admin_loss
    BEFORE UPDATE OF role, status OR DELETE ON public.profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.prevent_last_active_admin_loss();

REVOKE ALL ON FUNCTION public.acquire_profiles_admin_lock()
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.assert_admin_action_allowed(uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assert_admin_action_allowed(uuid)
    TO service_role;

REVOKE ALL ON FUNCTION public.suspend_profile_guarded(uuid, timestamptz)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.suspend_profile_guarded(uuid, timestamptz)
    TO service_role;

REVOKE ALL ON FUNCTION public.prevent_last_active_admin_loss()
    FROM PUBLIC, anon, authenticated;

COMMIT;
