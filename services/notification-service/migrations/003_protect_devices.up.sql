-- Refuse to silently retain unprotected legacy registrations.
ALTER TABLE notification_service.push_subscriptions ADD COLUMN IF NOT EXISTS sealed_device bytea;
ALTER TABLE notification_service.push_subscriptions DROP CONSTRAINT IF EXISTS protected_device;
ALTER TABLE notification_service.push_subscriptions ADD CONSTRAINT protected_device CHECK (
    status <> 'active' OR (sealed_device IS NOT NULL AND endpoint ~ '^v1:[a-f0-9]{64}$'
      AND p256dh_key ~ '^v1:[a-f0-9]{64}$' AND auth_key='redacted'));
CREATE INDEX IF NOT EXISTS notification_pending_match ON notification_service.notification_inbox_events
    (scheduled_for,id) WHERE processing_status='processed' AND cardinality(recipient_user_ids)=0;
INSERT INTO notification_service.schema_migrations(version) VALUES('003_protect_devices') ON CONFLICT DO NOTHING;
