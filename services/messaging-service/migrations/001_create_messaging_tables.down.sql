-- Milestone 1 Migration 001 (DOWN): Reverse schema, tables, constraints, and indexes cleanly.
BEGIN;

DROP TABLE IF EXISTS messaging_service.user_conversation_state;
DROP TABLE IF EXISTS messaging_service.message_receipts;
DROP TABLE IF EXISTS messaging_service.messages;
DROP TABLE IF EXISTS messaging_service.conversation_participants;
DROP TABLE IF EXISTS messaging_service.conversations;
DROP TABLE IF EXISTS messaging_service.schema_migrations;

DROP SCHEMA IF EXISTS messaging_service;

COMMIT;
