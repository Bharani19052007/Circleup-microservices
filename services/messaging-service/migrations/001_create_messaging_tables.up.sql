-- Milestone 1 Migration 001 (UP): Create messaging_service schema, core tables, indexes, constraints, and RLS.
BEGIN;

CREATE SCHEMA IF NOT EXISTS messaging_service;

REVOKE ALL ON SCHEMA messaging_service FROM PUBLIC;

-- 1. Conversations (Direct 1:1 and Group)
CREATE TABLE messaging_service.conversations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    type VARCHAR(16) NOT NULL CHECK (type IN ('direct', 'group')),
    direct_pair_key VARCHAR(80) UNIQUE,
    group_id UUID UNIQUE,
    title VARCHAR(120),
    avatar_url TEXT,
    created_by UUID NOT NULL,
    last_message_id UUID,
    last_message_seq BIGINT NOT NULL DEFAULT 0 CHECK (last_message_seq >= 0),
    last_message_preview VARCHAR(160),
    last_message_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT conversations_type_target_check CHECK (
        (type = 'direct' AND direct_pair_key IS NOT NULL AND group_id IS NULL) OR
        (type = 'group'  AND group_id IS NOT NULL AND direct_pair_key IS NULL)
    )
);

CREATE INDEX idx_conversations_updated_at
    ON messaging_service.conversations (updated_at DESC, id);

-- 2. Conversation Participants
CREATE TABLE messaging_service.conversation_participants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id UUID NOT NULL
        REFERENCES messaging_service.conversations(id)
        ON DELETE CASCADE,
    user_id UUID NOT NULL,
    role VARCHAR(16) NOT NULL DEFAULT 'member'
        CHECK (role IN ('member', 'owner')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    left_at TIMESTAMPTZ,
    muted_until TIMESTAMPTZ,
    CONSTRAINT cp_conversation_user_unique UNIQUE (conversation_id, user_id),
    CONSTRAINT cp_active_left_consistency CHECK (
        (is_active = TRUE AND left_at IS NULL) OR
        (is_active = FALSE AND left_at IS NOT NULL)
    )
);

CREATE INDEX idx_cp_user_active
    ON messaging_service.conversation_participants (user_id, conversation_id)
    WHERE is_active = TRUE;

-- 3. Persistent Messages (ordered per conversation by monotonic seq, idempotent by client_msg_id)
CREATE TABLE messaging_service.messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id UUID NOT NULL
        REFERENCES messaging_service.conversations(id)
        ON DELETE CASCADE,
    seq BIGINT NOT NULL CHECK (seq > 0),
    sender_id UUID NOT NULL,
    client_msg_id UUID NOT NULL,
    type VARCHAR(16) NOT NULL DEFAULT 'text'
        CHECK (type IN ('text', 'media', 'location', 'system')),
    body TEXT CHECK (body IS NULL OR CHAR_LENGTH(body) <= 4000),
    media_id UUID,
    media_metadata JSONB,
    location_payload JSONB,
    reply_to_message_id UUID
        REFERENCES messaging_service.messages(id)
        ON DELETE SET NULL,
    edited_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,
    deleted_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT messages_conv_seq_unique UNIQUE (conversation_id, seq),
    CONSTRAINT messages_idempotency_unique UNIQUE (conversation_id, sender_id, client_msg_id),
    CONSTRAINT messages_content_check CHECK (
        deleted_at IS NOT NULL OR
        body IS NOT NULL OR
        media_id IS NOT NULL OR
        location_payload IS NOT NULL
    )
);

CREATE INDEX idx_messages_conv_seq_desc
    ON messaging_service.messages (conversation_id, seq DESC);

CREATE INDEX idx_messages_sender_created
    ON messaging_service.messages (sender_id, created_at DESC);

-- 4. Per-Message Delivery & Read Receipts
CREATE TABLE messaging_service.message_receipts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    message_id UUID NOT NULL
        REFERENCES messaging_service.messages(id)
        ON DELETE CASCADE,
    conversation_id UUID NOT NULL
        REFERENCES messaging_service.conversations(id)
        ON DELETE CASCADE,
    user_id UUID NOT NULL,
    delivered_at TIMESTAMPTZ,
    read_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT message_receipts_msg_user_unique UNIQUE (message_id, user_id),
    CONSTRAINT message_receipts_read_after_delivered CHECK (
        read_at IS NULL OR delivered_at IS NOT NULL
    )
);

CREATE INDEX idx_receipts_conv_user_read
    ON messaging_service.message_receipts (conversation_id, user_id, read_at);

-- 5. Per-User Conversation Watermarks & Sidebar State
CREATE TABLE messaging_service.user_conversation_state (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id UUID NOT NULL
        REFERENCES messaging_service.conversations(id)
        ON DELETE CASCADE,
    user_id UUID NOT NULL,
    last_delivered_seq BIGINT NOT NULL DEFAULT 0 CHECK (last_delivered_seq >= 0),
    last_read_seq BIGINT NOT NULL DEFAULT 0 CHECK (last_read_seq >= 0),
    unread_count INTEGER NOT NULL DEFAULT 0 CHECK (unread_count >= 0),
    pinned_at TIMESTAMPTZ,
    archived_at TIMESTAMPTZ,
    cleared_before_seq BIGINT NOT NULL DEFAULT 0 CHECK (cleared_before_seq >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT ucs_conversation_user_unique UNIQUE (conversation_id, user_id),
    CONSTRAINT ucs_read_lte_delivered CHECK (last_read_seq <= last_delivered_seq)
);

CREATE INDEX idx_ucs_user_sidebar
    ON messaging_service.user_conversation_state (user_id, archived_at, pinned_at DESC, updated_at DESC);

-- Enable Row Level Security across all 5 tables (zero anon/authenticated policies)
ALTER TABLE messaging_service.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging_service.conversation_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging_service.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging_service.message_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging_service.user_conversation_state ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON ALL TABLES IN SCHEMA messaging_service FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        EXECUTE 'REVOKE ALL ON SCHEMA messaging_service FROM anon';
        EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA messaging_service FROM anon';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        EXECUTE 'REVOKE ALL ON SCHEMA messaging_service FROM authenticated';
        EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA messaging_service FROM authenticated';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA messaging_service TO service_role';
        EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON
            messaging_service.conversations, messaging_service.conversation_participants,
            messaging_service.messages, messaging_service.message_receipts,
            messaging_service.user_conversation_state TO service_role';
        IF to_regclass('messaging_service.schema_migrations') IS NOT NULL THEN
            EXECUTE 'REVOKE ALL ON messaging_service.schema_migrations FROM service_role';
        END IF;
    END IF;
END
$$;

COMMIT;
