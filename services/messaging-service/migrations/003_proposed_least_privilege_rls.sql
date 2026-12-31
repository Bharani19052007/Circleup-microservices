-- PROPOSED DESIGN ONLY — DO NOT APPLY TO SHARED SUPABASE WITHOUT APPROVAL
-- Replaces the overprivileged `postgres` Messaging runtime login with a
-- least-privilege `messaging_app` role (NOBYPASSRLS, no DDL, no DELETE, no ledger access).
--
-- Provisioning runbook (NOLOGIN in Git; never store credentials in SQL files):
--   1. Apply this SQL as DB owner after verifying migrations 001 & 002.
--   2. Generate a CSPRNG password out-of-band (Vault / secret manager) and run:
--        ALTER ROLE messaging_app WITH LOGIN PASSWORD '<csprng-password-out-of-band>';
--        GRANT CONNECT ON DATABASE postgres TO messaging_app;
--   3. Update MESSAGING_DATABASE_URL privately to authenticate as `messaging_app.<project-ref>`
--      (Supabase Session pooler) or `messaging_app` (direct).
--   4. Requires Messaging repositories to call `SELECT set_config('app.current_user_id', $1, true)`
--      inside each transaction before querying user-scoped rows.

BEGIN;

-- 1. Role (password MUST be provisioned out-of-band; NOLOGIN prevents passwordless login)
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'messaging_app') THEN
        CREATE ROLE messaging_app NOLOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE NOSUPERUSER;
    END IF;
END
$$;

-- 2. Schema, table, and function grants (no DELETE, no CREATE, no ledger access)
REVOKE ALL ON SCHEMA messaging_service FROM messaging_app;
GRANT USAGE ON SCHEMA messaging_service TO messaging_app;

GRANT SELECT, INSERT, UPDATE ON
    messaging_service.conversations,
    messaging_service.conversation_participants,
    messaging_service.messages,
    messaging_service.message_receipts,
    messaging_service.user_conversation_state
TO messaging_app;

GRANT EXECUTE ON FUNCTION messaging_service.send_message_tx(
    UUID, UUID, UUID, VARCHAR, TEXT, UUID, JSONB, JSONB, UUID
) TO messaging_app;

REVOKE ALL ON TABLE messaging_service.schema_migrations FROM messaging_app;

-- 3. Non-recursive membership & group-owner helpers (SECURITY DEFINER, empty search_path)
CREATE OR REPLACE FUNCTION messaging_service.is_active_participant(
    p_conv_id uuid,
    p_user_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT p_user_id IS NOT NULL AND EXISTS (
        SELECT 1
        FROM messaging_service.conversation_participants cp
        WHERE cp.conversation_id = p_conv_id
          AND cp.user_id = p_user_id
          AND cp.is_active
    );
$$;

CREATE OR REPLACE FUNCTION messaging_service.is_active_group_owner(
    p_conv_id uuid,
    p_user_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT p_user_id IS NOT NULL AND EXISTS (
        SELECT 1
        FROM messaging_service.conversations c
        INNER JOIN messaging_service.conversation_participants cp
            ON cp.conversation_id = c.id
        WHERE c.id = p_conv_id
          AND c.type = 'group'
          AND cp.user_id = p_user_id
          AND cp.is_active
          AND cp.role = 'owner'
    );
$$;

-- Allows INSERT ... RETURNING * to succeed inside the creation transaction before
-- the initial conversation_participants rows are inserted, without granting stale access
-- to a creator who later leaves the conversation.
CREATE OR REPLACE FUNCTION messaging_service.has_any_participant(
    p_conv_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM messaging_service.conversation_participants cp
        WHERE cp.conversation_id = p_conv_id
    );
$$;

-- Minimal boundary helpers for Group-Service-verified members joining an existing group conversation.
-- Messaging MUST verify live Group gRPC CheckMembership BEFORE invoking these.
CREATE OR REPLACE FUNCTION messaging_service.get_conversation_type_and_group(
    p_conv_id uuid
)
RETURNS TABLE (type varchar, group_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT c.type, c.group_id
    FROM messaging_service.conversations c
    WHERE c.id = p_conv_id
      AND NULLIF(current_setting('app.current_user_id', true), '') IS NOT NULL
      AND (
          c.type = 'group'
          OR messaging_service.is_active_participant(
              c.id,
              NULLIF(current_setting('app.current_user_id', true), '')::uuid
          )
      );
$$;

CREATE OR REPLACE FUNCTION messaging_service.sync_verified_group_conversation(
    p_group_id uuid,
    p_title varchar,
    p_avatar_url text,
    p_role varchar
)
RETURNS SETOF messaging_service.conversations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
    v_conv messaging_service.conversations%ROWTYPE;
BEGIN
    IF v_actor IS NULL THEN
        RAISE EXCEPTION 'ACTOR_CONTEXT_REQUIRED';
    END IF;
    IF p_role NOT IN ('member', 'owner') THEN
        RAISE EXCEPTION 'INVALID_ROLE';
    END IF;

    INSERT INTO messaging_service.conversations (type, group_id, title, avatar_url, created_by)
    VALUES ('group', p_group_id, p_title, p_avatar_url, v_actor)
    ON CONFLICT (group_id) DO UPDATE
    SET title = COALESCE(EXCLUDED.title, messaging_service.conversations.title),
        avatar_url = COALESCE(EXCLUDED.avatar_url, messaging_service.conversations.avatar_url),
        updated_at = NOW()
    RETURNING * INTO v_conv;

    INSERT INTO messaging_service.conversation_participants (conversation_id, user_id, role, is_active, left_at)
    VALUES (v_conv.id, v_actor, p_role, TRUE, NULL)
    ON CONFLICT (conversation_id, user_id) DO UPDATE
    SET role = EXCLUDED.role, is_active = TRUE, left_at = NULL;

    INSERT INTO messaging_service.user_conversation_state (conversation_id, user_id)
    VALUES (v_conv.id, v_actor)
    ON CONFLICT (conversation_id, user_id) DO NOTHING;

    RETURN NEXT v_conv;
END;
$$;

REVOKE ALL ON FUNCTION
    messaging_service.is_active_participant(uuid, uuid),
    messaging_service.is_active_group_owner(uuid, uuid),
    messaging_service.has_any_participant(uuid),
    messaging_service.get_conversation_type_and_group(uuid),
    messaging_service.sync_verified_group_conversation(uuid, varchar, text, varchar)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    messaging_service.is_active_participant(uuid, uuid),
    messaging_service.is_active_group_owner(uuid, uuid),
    messaging_service.has_any_participant(uuid),
    messaging_service.get_conversation_type_and_group(uuid),
    messaging_service.sync_verified_group_conversation(uuid, varchar, text, varchar)
TO messaging_app;

-- 4. Scoped RLS policies with explicit WITH CHECK (rehearsed on isolated PostgreSQL 18)
CREATE POLICY conv_member_select ON messaging_service.conversations
    FOR SELECT TO messaging_app
    USING (
        messaging_service.is_active_participant(id, NULLIF(current_setting('app.current_user_id', true), '')::uuid)
        OR (
            created_by = NULLIF(current_setting('app.current_user_id', true), '')::uuid
            AND NOT messaging_service.has_any_participant(id)
        )
    );

CREATE POLICY conv_insert ON messaging_service.conversations
    FOR INSERT TO messaging_app
    WITH CHECK (created_by = NULLIF(current_setting('app.current_user_id', true), '')::uuid);

CREATE POLICY conv_update ON messaging_service.conversations
    FOR UPDATE TO messaging_app
    USING (messaging_service.is_active_participant(id, NULLIF(current_setting('app.current_user_id', true), '')::uuid))
    WITH CHECK (messaging_service.is_active_participant(id, NULLIF(current_setting('app.current_user_id', true), '')::uuid));

CREATE POLICY cp_select ON messaging_service.conversation_participants
    FOR SELECT TO messaging_app
    USING (
        user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
        OR messaging_service.is_active_participant(conversation_id, NULLIF(current_setting('app.current_user_id', true), '')::uuid)
    );

CREATE POLICY cp_insert ON messaging_service.conversation_participants
    FOR INSERT TO messaging_app
    WITH CHECK (
        user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
        OR messaging_service.is_active_participant(conversation_id, NULLIF(current_setting('app.current_user_id', true), '')::uuid)
    );

CREATE POLICY cp_update ON messaging_service.conversation_participants
    FOR UPDATE TO messaging_app
    USING (
        user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
        OR messaging_service.is_active_participant(conversation_id, NULLIF(current_setting('app.current_user_id', true), '')::uuid)
    )
    WITH CHECK (
        user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
        OR messaging_service.is_active_participant(conversation_id, NULLIF(current_setting('app.current_user_id', true), '')::uuid)
    );

CREATE POLICY msg_select ON messaging_service.messages
    FOR SELECT TO messaging_app
    USING (messaging_service.is_active_participant(conversation_id, NULLIF(current_setting('app.current_user_id', true), '')::uuid));

CREATE POLICY msg_insert ON messaging_service.messages
    FOR INSERT TO messaging_app
    WITH CHECK (
        sender_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
        AND messaging_service.is_active_participant(conversation_id, sender_id)
    );

-- Sender may edit or soft-delete own messages; active group owner may soft-delete any message in their group.
CREATE POLICY msg_update ON messaging_service.messages
    FOR UPDATE TO messaging_app
    USING (
        sender_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
        OR messaging_service.is_active_group_owner(conversation_id, NULLIF(current_setting('app.current_user_id', true), '')::uuid)
    )
    WITH CHECK (
        sender_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
        OR (
            messaging_service.is_active_group_owner(conversation_id, NULLIF(current_setting('app.current_user_id', true), '')::uuid)
            AND deleted_at IS NOT NULL
        )
    );

CREATE POLICY rcpt_all ON messaging_service.message_receipts
    FOR ALL TO messaging_app
    USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)
    WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid);

CREATE POLICY ucs_select ON messaging_service.user_conversation_state
    FOR SELECT TO messaging_app
    USING (
        user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
        OR messaging_service.is_active_participant(conversation_id, NULLIF(current_setting('app.current_user_id', true), '')::uuid)
    );

CREATE POLICY ucs_insert ON messaging_service.user_conversation_state
    FOR INSERT TO messaging_app
    WITH CHECK (messaging_service.is_active_participant(conversation_id, NULLIF(current_setting('app.current_user_id', true), '')::uuid));

CREATE POLICY ucs_update ON messaging_service.user_conversation_state
    FOR UPDATE TO messaging_app
    USING (messaging_service.is_active_participant(conversation_id, NULLIF(current_setting('app.current_user_id', true), '')::uuid))
    WITH CHECK (messaging_service.is_active_participant(conversation_id, NULLIF(current_setting('app.current_user_id', true), '')::uuid));

COMMIT;
