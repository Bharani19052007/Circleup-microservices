DROP INDEX IF EXISTS notification_service.notification_pending_match;
ALTER TABLE notification_service.push_subscriptions DROP CONSTRAINT IF EXISTS protected_device;
ALTER TABLE notification_service.push_subscriptions DROP COLUMN IF EXISTS sealed_device;
DELETE FROM notification_service.schema_migrations WHERE version='003_protect_devices';
