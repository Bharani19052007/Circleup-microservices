
BEGIN;

-- ==========================================
-- CircleUp Group Microservice
-- Migration: 001_create_group_tables.sql
-- ==========================================


-- ==========================================
-- 1. GROUPS TABLE
-- ==========================================

CREATE TABLE IF NOT EXISTS public.groups (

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

CREATE TABLE IF NOT EXISTS public.group_members (

    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    group_id UUID NOT NULL,

    user_id UUID NOT NULL,

    role VARCHAR(20) NOT NULL DEFAULT 'MEMBER',

    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT group_members_group_id_fkey
        FOREIGN KEY (group_id)
        REFERENCES public.groups(id)
        ON DELETE CASCADE,

    CONSTRAINT group_members_group_id_user_id_key
        UNIQUE (group_id, user_id),

    CONSTRAINT group_members_role_check
        CHECK (role IN ('OWNER', 'MEMBER'))

);


-- ==========================================
-- 3. GROUP INVITATIONS TABLE
-- ==========================================

CREATE TABLE IF NOT EXISTS public.group_invitations (

    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    group_id UUID NOT NULL,

    invited_by UUID NOT NULL,

    invite_type VARCHAR(20) NOT NULL,

    recipient TEXT,

    token_hash TEXT,

    status VARCHAR(20) NOT NULL DEFAULT 'PENDING',

    expires_at TIMESTAMPTZ NOT NULL
        DEFAULT (NOW() + INTERVAL '7 days'),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    responded_at TIMESTAMPTZ,

    CONSTRAINT group_invitations_group_id_fkey
        FOREIGN KEY (group_id)
        REFERENCES public.groups(id)
        ON DELETE CASCADE,

    CONSTRAINT group_invitations_token_hash_key
        UNIQUE (token_hash),

    CONSTRAINT group_invitations_invite_type_check
        CHECK (invite_type IN (
            'EMAIL',
            'PHONE',
            'LINK'
        )),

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
-- 4. GROUP INDEXES
-- ==========================================

CREATE INDEX IF NOT EXISTS idx_groups_owner_id
ON public.groups (owner_id);


-- ==========================================
-- 5. GROUP MEMBER INDEXES
-- ==========================================

CREATE INDEX IF NOT EXISTS idx_group_members_user_id
ON public.group_members (user_id);


CREATE UNIQUE INDEX IF NOT EXISTS idx_one_owner_per_group
ON public.group_members (group_id)
WHERE role = 'OWNER';


-- ==========================================
-- 6. INVITATION INDEXES
-- ==========================================

CREATE INDEX IF NOT EXISTS idx_group_invitations_group_id
ON public.group_invitations (group_id);


CREATE INDEX IF NOT EXISTS idx_group_invitations_recipient
ON public.group_invitations (recipient);


CREATE INDEX IF NOT EXISTS idx_group_invitations_status_expires
ON public.group_invitations (status, expires_at);


-- ==========================================
-- 7. ROW LEVEL SECURITY
-- ==========================================

ALTER TABLE public.groups
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.group_members
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.group_invitations
ENABLE ROW LEVEL SECURITY;


COMMIT;
