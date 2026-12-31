-- PROPOSED AUTH MIGRATION 004 — Safe Google OAuth profile provisioning.
-- DO NOT apply to shared Supabase without explicit DB-owner and Auth-owner approval.
--
-- Upgrades public.handle_new_user() (existing auth.users AFTER INSERT trigger) so
-- first-time Google OAuth users get sanitized full_name and https:// avatar_url
-- populated automatically while preserving:
--   - hardcoded non-admin role = 'user' (ignores any role in raw_user_meta_data)
--   - default status = 'active'
--   - SECURITY DEFINER + SET search_path = ''
--   - existing email/password user behavior (metadata optional)
--   - ON CONFLICT (id) never overwrites role, status, or existing custom full_name/avatar_url
--
-- Manual rollback SQL (restores prior handle_new_user definition):
--   BEGIN;
--   CREATE OR REPLACE FUNCTION public.handle_new_user()
--   RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
--   BEGIN
--       INSERT INTO public.profiles (id, email, role)
--       VALUES (NEW.id, NEW.email, 'user')
--       ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email;
--       RETURN NEW;
--   END;
--   $$;
--   COMMIT;

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
    v_full_name text;
    v_raw_avatar text;
    v_avatar_url text;
BEGIN
    v_full_name := nullif(
        left(
            btrim(coalesce(
                NEW.raw_user_meta_data->>'full_name',
                NEW.raw_user_meta_data->>'name',
                ''
            )),
            120
        ),
        ''
    );

    v_raw_avatar := btrim(coalesce(
        NEW.raw_user_meta_data->>'avatar_url',
        NEW.raw_user_meta_data->>'picture',
        ''
    ));

    IF v_raw_avatar ~ '^https://[^\s]+$' AND char_length(v_raw_avatar) <= 2048 THEN
        v_avatar_url := v_raw_avatar;
    ELSE
        v_avatar_url := NULL;
    END IF;

    INSERT INTO public.profiles (id, email, role, status, full_name, avatar_url)
    VALUES (
        NEW.id,
        nullif(lower(btrim(coalesce(NEW.email, ''))), ''),
        'user',
        'active',
        v_full_name,
        v_avatar_url
    )
    ON CONFLICT (id)
    DO UPDATE SET
        email = COALESCE(EXCLUDED.email, public.profiles.email),
        full_name = COALESCE(nullif(btrim(public.profiles.full_name), ''), EXCLUDED.full_name),
        avatar_url = COALESCE(nullif(btrim(public.profiles.avatar_url), ''), EXCLUDED.avatar_url);

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

COMMIT;
