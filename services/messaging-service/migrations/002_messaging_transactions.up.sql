-- Milestone 1 Migration 002 (UP): Transactional stored procedures for atomic message sequencing & receipts.
BEGIN;

-- Atomic message persistence with FOR UPDATE conversation lock + client_msg_id idempotency.
CREATE OR REPLACE FUNCTION messaging_service.send_message_tx(
    p_conversation_id UUID,
    p_sender_id UUID,
    p_client_msg_id UUID,
    p_type VARCHAR(16),
    p_body TEXT,
    p_media_id UUID,
    p_media_metadata JSONB,
    p_location_payload JSONB,
    p_reply_to_message_id UUID
)
RETURNS TABLE (
    message_id UUID,
    conversation_id UUID,
    seq BIGINT,
    sender_id UUID,
    client_msg_id UUID,
    type VARCHAR(16),
    body TEXT,
    media_id UUID,
    media_metadata JSONB,
    location_payload JSONB,
    reply_to_message_id UUID,
    edited_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ,
    was_duplicate BOOLEAN
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_existing messaging_service.messages%ROWTYPE;
    v_inserted messaging_service.messages%ROWTYPE;
    v_is_active BOOLEAN;
    v_next_seq BIGINT;
    v_preview VARCHAR(160);
    v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
    IF p_conversation_id IS NULL OR p_sender_id IS NULL OR p_client_msg_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_ARGUMENT: conversation_id, sender_id, and client_msg_id are required';
    END IF;

    -- Lock conversation row first so concurrent senders & idempotency retries serialize deterministically per conversation.
    SELECT c.last_message_seq
    INTO v_next_seq
    FROM messaging_service.conversations c
    WHERE c.id = p_conversation_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'CONVERSATION_NOT_FOUND';
    END IF;

    -- Verify active participation.
    SELECT cp.is_active
    INTO v_is_active
    FROM messaging_service.conversation_participants cp
    WHERE cp.conversation_id = p_conversation_id
      AND cp.user_id = p_sender_id;

    IF NOT FOUND OR v_is_active IS NOT TRUE THEN
        RAISE EXCEPTION 'FORBIDDEN_PARTICIPANT';
    END IF;

    -- Check idempotency key after acquiring conversation lock so simultaneous duplicate retries see committed/locked state.
    SELECT *
    INTO v_existing
    FROM messaging_service.messages m
    WHERE m.conversation_id = p_conversation_id
      AND m.sender_id = p_sender_id
      AND m.client_msg_id = p_client_msg_id;

    IF FOUND THEN
        RETURN QUERY SELECT
            v_existing.id,
            v_existing.conversation_id,
            v_existing.seq,
            v_existing.sender_id,
            v_existing.client_msg_id,
            v_existing.type,
            v_existing.body,
            v_existing.media_id,
            v_existing.media_metadata,
            v_existing.location_payload,
            v_existing.reply_to_message_id,
            v_existing.edited_at,
            v_existing.deleted_at,
            v_existing.created_at,
            TRUE;
        RETURN;
    END IF;

    v_next_seq := v_next_seq + 1;

    IF p_reply_to_message_id IS NOT NULL THEN
        PERFORM 1
        FROM messaging_service.messages rm
        WHERE rm.id = p_reply_to_message_id
          AND rm.conversation_id = p_conversation_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'INVALID_REPLY_TARGET';
        END IF;
    END IF;

    INSERT INTO messaging_service.messages (
        conversation_id,
        seq,
        sender_id,
        client_msg_id,
        type,
        body,
        media_id,
        media_metadata,
        location_payload,
        reply_to_message_id,
        created_at
    ) VALUES (
        p_conversation_id,
        v_next_seq,
        p_sender_id,
        p_client_msg_id,
        COALESCE(NULLIF(TRIM(p_type), ''), 'text'),
        p_body,
        p_media_id,
        p_media_metadata,
        p_location_payload,
        p_reply_to_message_id,
        v_now
    )
    RETURNING * INTO v_inserted;

    v_preview := CASE
        WHEN v_inserted.type = 'media' THEN COALESCE(NULLIF(LEFT(TRIM(p_body), 160), ''), '[Media attachment]')
        WHEN v_inserted.type = 'location' THEN '[Shared location]'
        ELSE LEFT(COALESCE(TRIM(p_body), ''), 160)
    END;

    UPDATE messaging_service.conversations c
    SET
        last_message_id = v_inserted.id,
        last_message_seq = v_next_seq,
        last_message_preview = v_preview,
        last_message_at = v_now,
        updated_at = v_now
    WHERE c.id = p_conversation_id;

    -- Keep sender's own read watermark caught up; increment unread count for all other active participants.
    INSERT INTO messaging_service.user_conversation_state (
        conversation_id,
        user_id,
        last_delivered_seq,
        last_read_seq,
        unread_count,
        updated_at
    )
    SELECT
        cp.conversation_id,
        cp.user_id,
        CASE WHEN cp.user_id = p_sender_id THEN v_next_seq ELSE 0 END,
        CASE WHEN cp.user_id = p_sender_id THEN v_next_seq ELSE 0 END,
        CASE WHEN cp.user_id = p_sender_id THEN 0 ELSE 1 END,
        v_now
    FROM messaging_service.conversation_participants cp
    WHERE cp.conversation_id = p_conversation_id
      AND cp.is_active = TRUE
    ON CONFLICT ON CONSTRAINT ucs_conversation_user_unique DO UPDATE
    SET
        last_delivered_seq = CASE
            WHEN messaging_service.user_conversation_state.user_id = p_sender_id
            THEN GREATEST(messaging_service.user_conversation_state.last_delivered_seq, v_next_seq)
            ELSE messaging_service.user_conversation_state.last_delivered_seq
        END,
        last_read_seq = CASE
            WHEN messaging_service.user_conversation_state.user_id = p_sender_id
            THEN GREATEST(messaging_service.user_conversation_state.last_read_seq, v_next_seq)
            ELSE messaging_service.user_conversation_state.last_read_seq
        END,
        unread_count = CASE
            WHEN messaging_service.user_conversation_state.user_id = p_sender_id
            THEN 0
            ELSE messaging_service.user_conversation_state.unread_count + 1
        END,
        updated_at = v_now;

    RETURN QUERY SELECT
        v_inserted.id,
        v_inserted.conversation_id,
        v_inserted.seq,
        v_inserted.sender_id,
        v_inserted.client_msg_id,
        v_inserted.type,
        v_inserted.body,
        v_inserted.media_id,
        v_inserted.media_metadata,
        v_inserted.location_payload,
        v_inserted.reply_to_message_id,
        v_inserted.edited_at,
        v_inserted.deleted_at,
        v_inserted.created_at,
        FALSE;
END;
$$;

REVOKE ALL ON FUNCTION messaging_service.send_message_tx(UUID, UUID, UUID, VARCHAR, TEXT, UUID, JSONB, JSONB, UUID) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        EXECUTE 'REVOKE ALL ON FUNCTION messaging_service.send_message_tx(UUID, UUID, UUID, VARCHAR, TEXT, UUID, JSONB, JSONB, UUID) FROM anon';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        EXECUTE 'REVOKE ALL ON FUNCTION messaging_service.send_message_tx(UUID, UUID, UUID, VARCHAR, TEXT, UUID, JSONB, JSONB, UUID) FROM authenticated';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION messaging_service.send_message_tx(UUID, UUID, UUID, VARCHAR, TEXT, UUID, JSONB, JSONB, UUID) TO service_role';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'messaging_app') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION messaging_service.send_message_tx(UUID, UUID, UUID, VARCHAR, TEXT, UUID, JSONB, JSONB, UUID) TO messaging_app';
    END IF;
END
$$;

COMMIT;
