-- Milestone 1 Migration 002 (DOWN): Drop transactional message stored procedure cleanly.
BEGIN;

DROP FUNCTION IF EXISTS messaging_service.send_message_tx(
    UUID,
    UUID,
    UUID,
    VARCHAR,
    TEXT,
    UUID,
    JSONB,
    JSONB,
    UUID
);

COMMIT;
