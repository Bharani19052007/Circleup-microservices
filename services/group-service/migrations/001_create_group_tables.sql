BEGIN;

CREATE SCHEMA IF NOT EXISTS group_service;

-- ==========================================
-- 1. GROUPS TABLE
-- ==========================================

CREATE TABLE group_service.groups (

    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    name VARCHAR(100) NOT NULL,

    description TEXT,

    owner_id UUID NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT groups_name_check
        CHECK (CHAR_LENGTH(TRIM(name)) >= 1)
);


-- ==========================================
-- 2. GROUP MEMBERS TABLE
-- ==========================================

CREATE TABLE group_service.group_members (

    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    group_id UUID NOT NULL,

    user_id UUID NOT NULL,

    role VARCHAR(20) NOT NULL DEFAULT 'MEMBER',

    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT group_members_group_id_fkey
        FOREIGN KEY (group_id)
        REFERENCES group_service.groups(id)
        ON DELETE CASCADE,

    CONSTRAINT group_members_role_check
        CHECK (role IN ('OWNER', 'MEMBER')),

    CONSTRAINT group_members_group_id_user_id_key
        UNIQUE (group_id, user_id)
);


-- ==========================================
-- 3. GROUP INVITATIONS TABLE
-- ==========================================

CREATE TABLE group_service.group_invitations (

    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    group_id UUID NOT NULL,

    invited_by UUID NOT NULL,

    invite_type VARCHAR(20) NOT NULL,

    recipient TEXT,

    token_hash TEXT UNIQUE,

    status VARCHAR(20) NOT NULL DEFAULT 'PENDING',

    expires_at TIMESTAMPTZ NOT NULL
        DEFAULT (NOW() + INTERVAL '7 days'),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    responded_at TIMESTAMPTZ,

    CONSTRAINT group_invitations_group_id_fkey
        FOREIGN KEY (group_id)
        REFERENCES group_service.groups(id)
        ON DELETE CASCADE,

    CONSTRAINT group_invitations_invite_type_check
        CHECK (invite_type IN ('EMAIL', 'PHONE', 'LINK')),

    CONSTRAINT group_invitations_status_check
        CHECK (status IN (
            'PENDING',
            'ACCEPTED',
            'DECLINED',
            'EXPIRED',
            'REVOKED'
        )),

    CONSTRAINT group_invitations_check
        CHECK (
            (
                invite_type = 'LINK'
                AND token_hash IS NOT NULL
                AND recipient IS NULL
            )
            OR
            (
                invite_type IN ('EMAIL', 'PHONE')
                AND recipient IS NOT NULL
                AND CHAR_LENGTH(TRIM(recipient)) > 0
            )
        ),

    CONSTRAINT group_invitations_check1
        CHECK (expires_at > created_at)
);


-- ==========================================
-- 4. INDEXES
-- ==========================================

CREATE INDEX idx_groups_owner_id
ON group_service.groups(owner_id);

CREATE INDEX idx_group_members_user_id
ON group_service.group_members(user_id);

CREATE UNIQUE INDEX idx_one_owner_per_group
ON group_service.group_members(group_id)
WHERE role = 'OWNER';

CREATE INDEX idx_group_invitations_group_id
ON group_service.group_invitations(group_id);

CREATE INDEX idx_group_invitations_recipient
ON group_service.group_invitations(recipient);

CREATE INDEX idx_group_invitations_status_expires
ON group_service.group_invitations(status, expires_at);


-- ==========================================
-- 5. ROW LEVEL SECURITY
-- ==========================================

ALTER TABLE group_service.groups
ENABLE ROW LEVEL SECURITY;

ALTER TABLE group_service.group_members
ENABLE ROW LEVEL SECURITY;

ALTER TABLE group_service.group_invitations
ENABLE ROW LEVEL SECURITY;

COMMIT;