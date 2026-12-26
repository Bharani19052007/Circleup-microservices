-- Proposal only. Group-owned operational state, no Auth schema dependency.
BEGIN;
CREATE TABLE group_service.call_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id uuid REFERENCES group_service.groups(id) ON DELETE SET NULL,
    created_by uuid NOT NULL,
    call_type text NOT NULL CHECK (call_type IN ('voice', 'video')),
    room_name text NOT NULL UNIQUE,
    room_sid text UNIQUE,
    status text NOT NULL DEFAULT 'creating'
        CHECK (status IN ('creating', 'active', 'ending', 'ended')),
    created_at timestamptz NOT NULL DEFAULT now(),
    started_at timestamptz,
    ended_at timestamptz,
    ended_by uuid,
    CHECK ((status = 'ended') = (ended_at IS NOT NULL)),
    CHECK (status <> 'active' OR (started_at IS NOT NULL AND room_sid IS NOT NULL))
);
CREATE UNIQUE INDEX one_open_call ON group_service.call_sessions(group_id)
    WHERE status <> 'ended';

-- Called from invoker-rights triggers. Missing features or stale memberships deny.
CREATE FUNCTION group_service.call_allowed(g uuid, u uuid, kind text, generation uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
    SELECT EXISTS (
        SELECT FROM group_service.group_members m
        JOIN group_service.group_features v ON v.group_id = m.group_id
          AND v.feature = 'VOICE_CALLS' AND v.enabled
        WHERE m.group_id = g AND m.user_id = u AND m.role IN ('OWNER','MEMBER')
          AND (generation IS NULL OR generation = m.id)
          AND (kind = 'voice' OR (kind = 'video' AND EXISTS (
              SELECT FROM group_service.group_features f
              WHERE f.group_id = g AND f.feature = 'VIDEO_CALLS' AND f.enabled
          )))
    );
$$;
REVOKE ALL ON FUNCTION group_service.call_allowed(uuid,uuid,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION group_service.call_allowed(uuid,uuid,text,uuid) TO service_role;

CREATE FUNCTION group_service.guard_call_state() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.group_id IS NULL OR NEW.status <> 'creating' THEN
            RAISE EXCEPTION 'Invalid initial call';
        END IF;
    ELSIF NEW.status <> OLD.status AND NOT (
        (OLD.status = 'creating' AND NEW.status IN ('active', 'ending')) OR
        (OLD.status = 'active' AND NEW.status = 'ending') OR
        (OLD.status = 'ending' AND NEW.status = 'ended')
    ) THEN
        RAISE EXCEPTION 'Invalid call transition';
    END IF;
    IF NEW.status IN ('creating','active') AND NOT
        group_service.call_allowed(NEW.group_id, NEW.created_by, NEW.call_type, NULL) THEN
        RAISE EXCEPTION 'Call denied' USING ERRCODE = 'CU403';
    END IF;
    IF NEW.status = 'ending' AND NEW.ended_by IS NOT NULL AND NOT EXISTS (
        SELECT FROM group_service.group_members WHERE group_id = NEW.group_id
            AND user_id = NEW.ended_by AND role = 'OWNER'
    ) THEN
        RAISE EXCEPTION 'Owner required' USING ERRCODE = 'CU403';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION group_service.guard_call_state() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER guard_call_state BEFORE INSERT OR UPDATE OF status
    ON group_service.call_sessions FOR EACH ROW EXECUTE FUNCTION group_service.guard_call_state();

CREATE TABLE group_service.call_participants (
    call_id uuid REFERENCES group_service.call_sessions(id),
    user_id uuid,
    membership_id uuid NOT NULL, -- Preserve the generation after membership removal.
    authorized_at timestamptz NOT NULL DEFAULT now(),
    connected boolean NOT NULL DEFAULT false,
    revoked boolean NOT NULL DEFAULT false,
    changed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (call_id, user_id),
    CHECK (NOT (connected AND revoked))
);
-- Serialize admissions against the session UPDATE that starts termination.
CREATE FUNCTION group_service.guard_call_admission() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
    session_row group_service.call_sessions%ROWTYPE;
BEGIN
    SELECT * INTO session_row FROM group_service.call_sessions
        WHERE id = NEW.call_id AND status = 'active' FOR SHARE;
    IF NOT FOUND OR session_row.group_id IS NULL THEN
        RAISE EXCEPTION 'Inactive call' USING ERRCODE = 'CU409';
    END IF;
    IF NOT group_service.call_allowed(session_row.group_id, NEW.user_id,
            session_row.call_type, NEW.membership_id) THEN
        RAISE EXCEPTION 'Admission denied' USING ERRCODE = 'CU403';
    END IF;
    NEW.authorized_at := clock_timestamp();
    NEW.changed_at := NEW.authorized_at;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION group_service.guard_call_admission() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER guard_call_admission BEFORE INSERT OR UPDATE OF authorized_at, membership_id
    ON group_service.call_participants FOR EACH ROW EXECUTE FUNCTION group_service.guard_call_admission();

ALTER TABLE group_service.call_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_service.call_participants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON group_service.call_sessions, group_service.call_participants
    FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON group_service.call_sessions TO service_role;
GRANT UPDATE (status, room_sid, started_at, ended_by, ended_at)
    ON group_service.call_sessions TO service_role;
GRANT SELECT, INSERT ON group_service.call_participants TO service_role;
-- PostgREST upsert updates all submitted columns including the composite key.
GRANT UPDATE (call_id, user_id, membership_id, authorized_at, connected, revoked, changed_at)
    ON group_service.call_participants TO service_role;
COMMIT;
