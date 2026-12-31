-- Disposable fixture cleanup only. Retain live queues and use a forward repair.
DO $$
BEGIN
    IF current_database() !~ '^(cu13_disposable|cu1311_owners_[0-9]+)$' THEN
        RAISE EXCEPTION 'Fixture database required';
    END IF;
    DROP SCHEMA IF EXISTS notification_service CASCADE;
END $$;
