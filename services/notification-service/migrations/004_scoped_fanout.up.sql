CREATE TABLE IF NOT EXISTS notification_service.notification_matches (
    user_id uuid NOT NULL,
    inbox_id uuid NOT NULL REFERENCES notification_service.notification_inbox_events(id),
    checked_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(user_id,inbox_id)
);
ALTER TABLE notification_service.notification_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_service.notification_matches FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS matches_service ON notification_service.notification_matches;
CREATE POLICY matches_service ON notification_service.notification_matches FOR ALL
    USING(notification_service.is_service_scope()) WITH CHECK(notification_service.is_service_scope());
REVOKE ALL ON notification_service.notification_matches FROM PUBLIC;
GRANT SELECT,INSERT ON notification_service.notification_matches TO notification_app;
CREATE INDEX IF NOT EXISTS notification_scoped_due ON notification_service.notification_inbox_events(scheduled_for,id)
    WHERE processing_status='processed' AND group_id IS NOT NULL;
INSERT INTO notification_service.schema_migrations(version) VALUES('004_scoped_fanout') ON CONFLICT DO NOTHING;
