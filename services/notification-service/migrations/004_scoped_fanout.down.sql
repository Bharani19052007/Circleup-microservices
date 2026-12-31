DROP TABLE IF EXISTS notification_service.notification_matches;
DROP INDEX IF EXISTS notification_service.notification_scoped_due;
DELETE FROM notification_service.schema_migrations WHERE version='004_scoped_fanout';
