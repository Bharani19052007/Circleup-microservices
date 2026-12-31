-- CircleUp Notification Service Migration 002: Role, Forced RLS, Immutability & Retention (CU-81)
-- LOCAL MIGRATION ONLY - DO NOT APPLY TO SHARED SUPABASE WITHOUT DB-OWNER APPROVAL.

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'notification_app') THEN
        CREATE ROLE notification_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
    END IF;
    IF EXISTS (SELECT FROM pg_roles WHERE rolname='notification_app' AND
        (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication))
        OR EXISTS (SELECT FROM pg_auth_members WHERE member='notification_app'::regrole)
    THEN RAISE EXCEPTION 'Unsafe notification_app role'; END IF;
END;
$$;

-- Helper functions with locked search_path
CREATE OR REPLACE FUNCTION notification_service.current_user_id()
RETURNS uuid
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
    SELECT NULLIF(current_setting('app.current_user_id', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION notification_service.is_service_scope()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
    SELECT COALESCE(current_setting('app.service_scope', true), '') = 'service';
$$;

CREATE OR REPLACE FUNCTION notification_service.guard_audit_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    RAISE EXCEPTION 'Notification audit logs are immutable'
        USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS trg_ntf_audit_immutable ON notification_service.notification_audit_logs;
CREATE TRIGGER trg_ntf_audit_immutable BEFORE UPDATE OR DELETE ON notification_service.notification_audit_logs
FOR EACH ROW EXECUTE FUNCTION notification_service.guard_audit_immutability();

CREATE OR REPLACE FUNCTION notification_service.prune_expired_notifications(p_batch_size integer DEFAULT 500)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_limit integer := GREATEST(1, LEAST(COALESCE(p_batch_size, 500), 5000));
    v_deleted integer := 0;
BEGIN
    IF NOT notification_service.is_service_scope() THEN
        RAISE EXCEPTION 'SERVICE_SCOPE_REQUIRED' USING ERRCODE = '42501';
    END IF;

    WITH doomed AS (
        SELECT id FROM notification_service.notifications
         WHERE expires_at <= now()
         ORDER BY expires_at, id
         LIMIT v_limit
    ),
    del_jobs AS (
        DELETE FROM notification_service.notification_delivery_jobs j
         USING doomed d
         WHERE j.notification_id = d.id
    ),
    del_ntfs AS (
        DELETE FROM notification_service.notifications n
         USING doomed d
         WHERE n.id = d.id
         RETURNING n.id
    )
    SELECT count(*)::integer INTO v_deleted FROM del_ntfs;

    RETURN v_deleted;
END;
$$;

-- Force RLS on all runtime tables
ALTER TABLE notification_service.notification_inbox_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_service.notification_inbox_events FORCE ROW LEVEL SECURITY;
ALTER TABLE notification_service.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_service.notifications FORCE ROW LEVEL SECURITY;
ALTER TABLE notification_service.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_service.notification_preferences FORCE ROW LEVEL SECURITY;
ALTER TABLE notification_service.push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_service.push_subscriptions FORCE ROW LEVEL SECURITY;
ALTER TABLE notification_service.notification_delivery_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_service.notification_delivery_jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE notification_service.notification_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_service.notification_audit_logs FORCE ROW LEVEL SECURITY;
ALTER TABLE notification_service.account_lifecycle_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_service.account_lifecycle_state FORCE ROW LEVEL SECURITY;
ALTER TABLE notification_service.account_lifecycle_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_service.account_lifecycle_events FORCE ROW LEVEL SECURITY;

-- Policies: notifications (strict recipient scope; service writes/drains)
DROP POLICY IF EXISTS ntf_select ON notification_service.notifications;
CREATE POLICY ntf_select ON notification_service.notifications
    FOR SELECT USING (
        notification_service.is_service_scope()
        OR recipient_user_id = notification_service.current_user_id()
    );

DROP POLICY IF EXISTS ntf_insert_service ON notification_service.notifications;
CREATE POLICY ntf_insert_service ON notification_service.notifications
    FOR INSERT WITH CHECK (notification_service.is_service_scope());

DROP POLICY IF EXISTS ntf_update_recipient ON notification_service.notifications;
CREATE POLICY ntf_update_recipient ON notification_service.notifications
    FOR UPDATE USING (
        notification_service.is_service_scope()
        OR recipient_user_id = notification_service.current_user_id()
    ) WITH CHECK (
        notification_service.is_service_scope()
        OR recipient_user_id = notification_service.current_user_id()
    );

DROP POLICY IF EXISTS ntf_delete_service ON notification_service.notifications;
CREATE POLICY ntf_delete_service ON notification_service.notifications
    FOR DELETE USING (notification_service.is_service_scope());

-- Policies: notification_preferences (strict owner scope)
DROP POLICY IF EXISTS ntf_prefs_all ON notification_service.notification_preferences;
CREATE POLICY ntf_prefs_all ON notification_service.notification_preferences
    FOR ALL USING (
        notification_service.is_service_scope()
        OR user_id = notification_service.current_user_id()
    ) WITH CHECK (
        notification_service.is_service_scope()
        OR user_id = notification_service.current_user_id()
    );

-- Policies: push_subscriptions (strict owner scope)
DROP POLICY IF EXISTS push_subs_all ON notification_service.push_subscriptions;
CREATE POLICY push_subs_all ON notification_service.push_subscriptions
    FOR ALL USING (
        notification_service.is_service_scope()
        OR user_id = notification_service.current_user_id()
    ) WITH CHECK (
        notification_service.is_service_scope()
        OR user_id = notification_service.current_user_id()
    );
DROP POLICY IF EXISTS ntf_inbox_service ON notification_service.notification_inbox_events;
CREATE POLICY ntf_inbox_service ON notification_service.notification_inbox_events FOR ALL USING (notification_service.is_service_scope()) WITH CHECK (notification_service.is_service_scope());
DROP POLICY IF EXISTS ntf_jobs_service ON notification_service.notification_delivery_jobs;
CREATE POLICY ntf_jobs_service ON notification_service.notification_delivery_jobs FOR ALL USING (notification_service.is_service_scope()) WITH CHECK (notification_service.is_service_scope());
DROP POLICY IF EXISTS ntf_lc_state_service ON notification_service.account_lifecycle_state;
CREATE POLICY ntf_lc_state_service ON notification_service.account_lifecycle_state FOR ALL USING (notification_service.is_service_scope()) WITH CHECK (notification_service.is_service_scope());
DROP POLICY IF EXISTS ntf_lc_events_service ON notification_service.account_lifecycle_events;
CREATE POLICY ntf_lc_events_service ON notification_service.account_lifecycle_events FOR ALL USING (notification_service.is_service_scope()) WITH CHECK (notification_service.is_service_scope());
DROP POLICY IF EXISTS ntf_audit_select_service ON notification_service.notification_audit_logs;
CREATE POLICY ntf_audit_select_service ON notification_service.notification_audit_logs FOR SELECT USING (notification_service.is_service_scope());
DROP POLICY IF EXISTS ntf_audit_insert_service ON notification_service.notification_audit_logs;
CREATE POLICY ntf_audit_insert_service ON notification_service.notification_audit_logs FOR INSERT WITH CHECK (notification_service.is_service_scope());
REVOKE ALL ON SCHEMA notification_service FROM PUBLIC;
GRANT USAGE ON SCHEMA notification_service TO notification_app;

REVOKE ALL ON ALL TABLES IN SCHEMA notification_service FROM PUBLIC;
GRANT SELECT ON notification_service.schema_migrations TO notification_app;
GRANT SELECT ON notification_service.notification_templates TO notification_app;
GRANT SELECT, INSERT, UPDATE ON notification_service.notification_inbox_events TO notification_app;
GRANT SELECT, INSERT ON notification_service.notifications TO notification_app;
GRANT UPDATE (is_read, read_at, is_archived, archived_at) ON notification_service.notifications TO notification_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON notification_service.notification_preferences TO notification_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON notification_service.push_subscriptions TO notification_app;
GRANT SELECT, INSERT, UPDATE ON notification_service.notification_delivery_jobs TO notification_app;
GRANT SELECT, INSERT ON notification_service.notification_audit_logs TO notification_app;
GRANT SELECT, INSERT, UPDATE ON notification_service.account_lifecycle_state TO notification_app;
GRANT SELECT, INSERT ON notification_service.account_lifecycle_events TO notification_app;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA notification_service FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notification_service.current_user_id() TO notification_app;
GRANT EXECUTE ON FUNCTION notification_service.is_service_scope() TO notification_app;
GRANT EXECUTE ON FUNCTION notification_service.prune_expired_notifications(integer) TO notification_app;

INSERT INTO notification_service.schema_migrations (version)
VALUES ('002_notification_rls_and_role')
ON CONFLICT (version) DO NOTHING;
