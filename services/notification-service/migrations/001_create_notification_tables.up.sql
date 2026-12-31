-- CircleUp Notification Service Migration 001: Core Schema (CU-81)
-- Dedicated notification_service schema. Zero cross-schema ON DELETE CASCADE FKs.
-- LOCAL MIGRATION ONLY - DO NOT APPLY TO SHARED SUPABASE WITHOUT DB-OWNER APPROVAL.

CREATE SCHEMA IF NOT EXISTS notification_service;

CREATE TABLE IF NOT EXISTS notification_service.schema_migrations (
    version text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
);

-- Template catalog: privacy-safe lock-screen defaults (never expose message text,
-- exact coordinates, financial figures, or sensitive account details on lock screens).
CREATE TABLE IF NOT EXISTS notification_service.notification_templates (
    event_type text PRIMARY KEY,
    category text NOT NULL CHECK (category IN (
        'auth_security', 'groups', 'messaging', 'calls', 'expenses', 'payments', 'location', 'events'
    )),
    default_priority text NOT NULL DEFAULT 'normal' CHECK (default_priority IN ('low', 'normal', 'high', 'critical')),
    in_app_title text NOT NULL,
    in_app_body text NOT NULL,
    lock_screen_title text NOT NULL,
    lock_screen_body text NOT NULL,
    bypass_quiet_hours boolean NOT NULL DEFAULT false,
    retention_days integer NOT NULL DEFAULT 90 CHECK (retention_days BETWEEN 7 AND 730),
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Durable ingested event envelope (independent of Expense/Payment outbox delivered flags).
CREATE TABLE IF NOT EXISTS notification_service.notification_inbox_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    schema_version text NOT NULL DEFAULT '1.0' CHECK (schema_version = '1.0'),
    event_id uuid NOT NULL,
    source_service text NOT NULL CHECK (source_service IN (
        'auth-user-service', 'group-service', 'messaging-service',
        'expense-service', 'payment-service', 'location-service', 'event-planning-service'
    )),
    event_type text NOT NULL CHECK (char_length(event_type) BETWEEN 3 AND 100),
    category text NOT NULL CHECK (category IN (
        'auth_security', 'groups', 'messaging', 'calls', 'expenses', 'payments', 'location', 'events'
    )),
    actor_user_id uuid,
    group_id uuid,
    recipient_user_ids uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
    resource_type text NOT NULL CHECK (char_length(resource_type) BETWEEN 1 AND 64),
    resource_id text NOT NULL CHECK (char_length(resource_id) BETWEEN 1 AND 128),
    payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (octet_length(payload::text) <= 8192),
    occurred_at timestamptz NOT NULL,
    scheduled_for timestamptz NOT NULL DEFAULT now(),
    processing_status text NOT NULL DEFAULT 'pending' CHECK (processing_status IN (
        'pending', 'leased', 'processed', 'suppressed', 'failed'
    )),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    max_attempts integer NOT NULL DEFAULT 8 CHECK (max_attempts BETWEEN 1 AND 20),
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    lease_token uuid,
    lease_expires_at timestamptz,
    last_error_code text,
    processed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_notification_inbox_source_event UNIQUE (source_service, event_id)
);

CREATE INDEX IF NOT EXISTS idx_ntf_inbox_due
    ON notification_service.notification_inbox_events (processing_status, scheduled_for, next_attempt_at, created_at)
    WHERE processing_status IN ('pending', 'leased');

CREATE INDEX IF NOT EXISTS idx_ntf_inbox_lease
    ON notification_service.notification_inbox_events (lease_expires_at)
    WHERE processing_status = 'leased';

-- Durable per-recipient inbox (source of truth for unread counts & multi-device sync).
CREATE TABLE IF NOT EXISTS notification_service.notifications (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    recipient_user_id uuid NOT NULL,
    event_id uuid NOT NULL,
    source_service text NOT NULL,
    event_type text NOT NULL,
    category text NOT NULL CHECK (category IN (
        'auth_security', 'groups', 'messaging', 'calls', 'expenses', 'payments', 'location', 'events'
    )),
    group_id uuid,
    actor_user_id uuid,
    resource_type text NOT NULL,
    resource_id text NOT NULL,
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 140),
    body_preview text NOT NULL CHECK (char_length(body_preview) BETWEEN 1 AND 300),
    lock_screen_title text NOT NULL CHECK (char_length(lock_screen_title) BETWEEN 1 AND 80),
    lock_screen_body text NOT NULL CHECK (char_length(lock_screen_body) BETWEEN 1 AND 140),
    deep_link_path text NOT NULL CHECK (deep_link_path LIKE '/%' AND deep_link_path NOT LIKE '//%'),
    dedupe_key text NOT NULL CHECK (char_length(dedupe_key) BETWEEN 3 AND 200),
    priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'critical')),
    is_read boolean NOT NULL DEFAULT false,
    read_at timestamptz,
    is_archived boolean NOT NULL DEFAULT false,
    archived_at timestamptz,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (octet_length(metadata::text) <= 2048),
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '90 days'),
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_notifications_recipient_dedupe UNIQUE (recipient_user_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_notifications_unread
    ON notification_service.notifications (recipient_user_id, created_at DESC)
    WHERE is_archived = false AND is_read = false;

CREATE INDEX IF NOT EXISTS idx_notifications_feed
    ON notification_service.notifications (recipient_user_id, is_archived, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_category
    ON notification_service.notifications (recipient_user_id, category, is_archived, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_expires
    ON notification_service.notifications (expires_at);

-- Per-user notification preferences, muted groups, and timezone-aware quiet hours.
CREATE TABLE IF NOT EXISTS notification_service.notification_preferences (
    user_id uuid PRIMARY KEY,
    in_app_enabled boolean NOT NULL DEFAULT true,
    push_enabled boolean NOT NULL DEFAULT false,
    email_enabled boolean NOT NULL DEFAULT false,
    preview_on_lock_screen boolean NOT NULL DEFAULT false,
    category_prefs jsonb NOT NULL DEFAULT '{
        "auth_security": {"inApp": true, "push": true, "email": true},
        "groups": {"inApp": true, "push": true, "email": false},
        "messaging": {"inApp": true, "push": true, "email": false},
        "calls": {"inApp": true, "push": true, "email": false},
        "expenses": {"inApp": true, "push": true, "email": false},
        "payments": {"inApp": true, "push": true, "email": true},
        "location": {"inApp": true, "push": false, "email": false},
        "events": {"inApp": true, "push": true, "email": false}
    }'::jsonb,
    muted_groups jsonb NOT NULL DEFAULT '{}'::jsonb,
    quiet_hours_enabled boolean NOT NULL DEFAULT false,
    quiet_hours_start text NOT NULL DEFAULT '22:00' CHECK (quiet_hours_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    quiet_hours_end text NOT NULL DEFAULT '07:00' CHECK (quiet_hours_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    timezone text NOT NULL DEFAULT 'UTC' CHECK (char_length(timezone) BETWEEN 1 AND 64),
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- Authorized Web Push device subscriptions (never stores OS permissions or VAPID private keys).
CREATE TABLE IF NOT EXISTS notification_service.push_subscriptions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    endpoint text NOT NULL UNIQUE CHECK (char_length(endpoint) BETWEEN 12 AND 1024),
    p256dh_key text NOT NULL CHECK (char_length(p256dh_key) BETWEEN 16 AND 256),
    auth_key text NOT NULL CHECK (char_length(auth_key) BETWEEN 8 AND 128),
    user_agent_label text NOT NULL DEFAULT 'Browser' CHECK (char_length(user_agent_label) BETWEEN 1 AND 120),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'expired')),
    failure_count integer NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
    last_success_at timestamptz,
    last_failure_at timestamptz,
    revoked_at timestamptz,
    revoked_reason text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_push_subs_user_active
    ON notification_service.push_subscriptions (user_id, status)
    WHERE status = 'active';

-- Independent per-channel delivery jobs (in_app, web_push, email).
CREATE TABLE IF NOT EXISTS notification_service.notification_delivery_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    notification_id uuid NOT NULL REFERENCES notification_service.notifications(id) ON DELETE RESTRICT,
    recipient_user_id uuid NOT NULL,
    channel text NOT NULL CHECK (channel IN ('in_app', 'web_push', 'email')),
    subscription_id uuid REFERENCES notification_service.push_subscriptions(id) ON DELETE RESTRICT,
    subscription_scope text NOT NULL DEFAULT 'default',
    status text NOT NULL DEFAULT 'pending' CHECK (status IN (
        'pending', 'leased', 'sent', 'suppressed', 'failed', 'cancelled'
    )),
    suppression_reason text,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    max_attempts integer NOT NULL DEFAULT 6 CHECK (max_attempts BETWEEN 1 AND 20),
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    lease_token uuid,
    lease_expires_at timestamptz,
    provider_name text,
    provider_message_id text,
    last_error_code text,
    sent_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_delivery_job_once UNIQUE (notification_id, channel, subscription_scope)
);

CREATE INDEX IF NOT EXISTS idx_delivery_jobs_due
    ON notification_service.notification_delivery_jobs (status, next_attempt_at, created_at)
    WHERE status IN ('pending', 'leased');

CREATE INDEX IF NOT EXISTS idx_delivery_jobs_recipient_pending
    ON notification_service.notification_delivery_jobs (recipient_user_id, status)
    WHERE status IN ('pending', 'leased');

-- Append-only immutable audit log (SQLSTATE 55000 on UPDATE/DELETE).
CREATE TABLE IF NOT EXISTS notification_service.notification_audit_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_service text NOT NULL,
    actor_user_id uuid,
    recipient_user_id uuid,
    action text NOT NULL CHECK (char_length(action) BETWEEN 2 AND 80),
    resource_type text NOT NULL,
    resource_id text NOT NULL,
    details jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ntf_audit_created
    ON notification_service.notification_audit_logs (created_at DESC);

-- Monotonic account lifecycle tracking (prevents stale events reactivating deleted accounts).
CREATE TABLE IF NOT EXISTS notification_service.account_lifecycle_state (
    user_id uuid PRIMARY KEY,
    status text NOT NULL CHECK (status IN ('ACTIVE', 'SUSPENDED', 'DELETED')),
    account_version bigint NOT NULL CHECK (account_version >= 0),
    occurred_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notification_service.account_lifecycle_events (
    event_id uuid PRIMARY KEY,
    user_id uuid NOT NULL,
    status text NOT NULL CHECK (status IN ('ACTIVE', 'SUSPENDED', 'DELETED')),
    account_version bigint NOT NULL CHECK (account_version >= 0),
    occurred_at timestamptz NOT NULL,
    outcome text NOT NULL CHECK (outcome IN ('applied', 'stale_ignored')),
    received_at timestamptz NOT NULL DEFAULT now()
);

-- Seed privacy-safe notification templates (zero historical notifications emitted).
INSERT INTO notification_service.notification_templates
    (event_type, category, default_priority, in_app_title, in_app_body, lock_screen_title, lock_screen_body, bypass_quiet_hours, retention_days)
VALUES
    ('auth.security_alert', 'auth_security', 'critical', 'Security Alert', 'There is an important security update on your account.', 'CircleUp Security', 'Open CircleUp to review an account alert.', true, 180),
    ('auth.password_changed', 'auth_security', 'high', 'Password Updated', 'Your account password was changed.', 'CircleUp Security', 'Open CircleUp to review an account update.', true, 180),
    ('auth.new_signin', 'auth_security', 'high', 'New Sign-In', 'A new sign-in was detected on your account.', 'CircleUp Security', 'Open CircleUp to review sign-in activity.', true, 180),
    ('group.invitation_received', 'groups', 'normal', 'Group Invitation', 'You received a new invitation to join a group.', 'CircleUp', 'You have a new group invitation.', false, 60),
    ('group.member_joined', 'groups', 'low', 'New Group Member', 'A member joined your group.', 'CircleUp', 'There is an update in one of your groups.', false, 60),
    ('group.member_removed', 'groups', 'normal', 'Group Membership Update', 'Your group membership was updated.', 'CircleUp', 'There is an update in one of your groups.', false, 90),
    ('group.updated', 'groups', 'low', 'Group Updated', 'Group details or settings were updated.', 'CircleUp', 'There is an update in one of your groups.', false, 60),
    ('messaging.new_message', 'messaging', 'normal', 'New Message', 'You have a new message in CircleUp.', 'CircleUp', 'You have a new message.', false, 30),
    ('messaging.mention', 'messaging', 'high', 'You Were Mentioned', 'Someone mentioned you in a conversation.', 'CircleUp', 'You have a new mention.', false, 60),
    ('messaging.reply', 'messaging', 'normal', 'New Reply', 'Someone replied to your message.', 'CircleUp', 'You have a new reply.', false, 60),
    ('messaging.missed_call', 'calls', 'high', 'Missed Call', 'You missed a group call in CircleUp.', 'CircleUp', 'You have a missed call.', false, 60),
    ('expense.created', 'expenses', 'normal', 'New Expense Added', 'A new shared expense was recorded in your group.', 'CircleUp', 'There is a new expense update.', false, 90),
    ('expense.updated', 'expenses', 'normal', 'Expense Updated', 'A shared expense was updated in your group.', 'CircleUp', 'There is an expense update.', false, 90),
    ('expense.settlement_requested', 'expenses', 'normal', 'Settlement Update', 'A settlement was recorded in your group.', 'CircleUp', 'There is a settlement update.', false, 90),
    ('expense.settlement_confirmed', 'expenses', 'normal', 'Settlement Confirmed', 'A group settlement has been confirmed.', 'CircleUp', 'There is a settlement update.', false, 90),
    ('payment.requested', 'payments', 'high', 'Payment Request', 'You received a payment request in your group.', 'CircleUp', 'You have a payment update.', false, 180),
    ('payment.confirmed', 'payments', 'high', 'Payment Confirmed', 'A payment status was updated to confirmed.', 'CircleUp', 'You have a payment update.', false, 180),
    ('payment.failed', 'payments', 'high', 'Payment Failed', 'A payment attempt did not complete.', 'CircleUp', 'You have a payment update.', false, 180),
    ('payment.refunded', 'payments', 'high', 'Payment Refunded', 'A refund was processed for a payment.', 'CircleUp', 'You have a payment update.', false, 180),
    ('location.sharing_started', 'location', 'normal', 'Location Sharing Active', 'A group member started sharing their live location.', 'CircleUp', 'There is a location sharing update.', false, 14),
    ('location.pin_created', 'location', 'low', 'New Group Pin', 'A new place pin was shared in your group.', 'CircleUp', 'There is a location update in your group.', false, 30),
    ('event.invitation_received', 'events', 'normal', 'Event Invitation', 'You are invited to an upcoming group event.', 'CircleUp', 'You have a new event invitation.', false, 90),
    ('event.rsvp_changed', 'events', 'low', 'RSVP Updated', 'A member updated their RSVP status.', 'CircleUp', 'There is an event update.', false, 60),
    ('event.reminder', 'events', 'high', 'Event Reminder', 'An upcoming group event starts soon.', 'CircleUp', 'You have an upcoming event reminder.', false, 30)
ON CONFLICT (event_type) DO NOTHING;

INSERT INTO notification_service.schema_migrations (version)
VALUES ('001_create_notification_tables')
ON CONFLICT (version) DO NOTHING;
