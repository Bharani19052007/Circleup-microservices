# Shared-Fixture Integration Testing Plan (Existing CircleUp Supabase Project)

Status: **ACTIVE STRATEGY — PLANNING & READ-ONLY INVENTORY COMPLETE; NO WRITES OR MIGRATIONS EXECUTED**
Last updated: 2026-12-24 (`origin/develop` `5f688d4` [PR #18, #19, #20 merged]; `origin/feature/auth-user` `4e6a1f7`; `origin/feature/location` `370dea6`; `origin/feature/media` `cf02df7`)

> **Decision update**: The previously proposed dedicated hosted Supabase project (`CircleUp-Integration-Test`) is **cancelled**. All four services already share the **existing** CircleUp Supabase database (`same_ref_as_auth = true`, `same_ref_as_group = true` verified via hostname comparison without printing project refs). Existing dedicated-project blocklists (`verify-integration-env.mjs`, `run-group-db-acceptance.mjs`, `run-media-populated-acceptance.mjs`) are **preserved intact**.

---

## 1. Shared-Fixture Safety Architecture (Task 1)

Separate shared-fixture tooling lives outside Git in the session scratch folder (`shared-fixture/`):
- `verify-shared-fixture-env.mjs` — default-deny validator (refuses missing `--mode`, `--run-id`, `--allow-ref`, `--confirm-db-identity`, `--manifest`; forbids deprecated `AUTH_SERVICE_GRPC_KEY` and legacy compromised key reuse).
- `fixture-manifest.example.json` — exact UUID & sentinel manifest template (`writes_approved: false`, `destructive_approved: false`, `common_cleanup_worker_isolated: false`).
- `run-shared-group-fixture.mjs` — `dry-run` / `read-only` / guarded `write` (blocks all delete triggers & migration `015` on shared DB).
- `run-shared-media-fixture.mjs` — `dry-run` / `read-only` (blocks `DeleteGroupMedia`, `DeleteGroupProfileMedia`, and legacy row edits).
- `docker-compose.shared-fixture.yml` — separate project `circleup-shared-fixture-test`, network `circleup-shared-fixture-net`, loopback ports `25001/25051`, `23002/25052`, `25000/25053`, `25004/25054`, cleanup worker **disabled by default** via profile `cleanup-worker-disabled-by-default`, `AUTH_GRPC_ENABLED: "false"`.

**Mandatory controls before any future write/destructive run**:
1. Default-deny execution with explicit `--allow-ref` + independent `--confirm-db-identity`.
2. Unique `--run-id` (`cit-YYYYMMDD-<6-16 alnum>`) and exact fixture UUID manifest (`user_ids`, `group_ids`, `media_ids`, `pin_ids`).
3. Dedicated storage object prefix strictly under `test-fixtures/<run_id>/`.
4. Separate `--approve-writes` (+ `manifest.writes_approved=true`) and `--approve-destructive` (+ `manifest.destructive_approved=true` + `common_cleanup_worker_isolated=true`).
5. Ownership check before every mutation, exact affected-row count assertion, baseline vs post-operation sentinel comparisons, immediate halt on any mismatch.
6. **Hard prohibition**: no table truncation, broad deletes, schema resets, deletion of existing accounts, or edits to legacy non-UUID `media` rows.

> **Security limitation (be explicit)**: Supabase `service_role` / secret keys **bypass PostgreSQL RLS across all schemas and Storage** in this single shared project. CLI flags, manifests, and Compose variables are **application-level guardrails, NOT database security boundaries**.

---

## 2. Read-Only Existing Database Inventory (Task 2 — Verified 2026-12-24)

Executed with zero writes, zero PII, zero tokens, zero URLs, and zero secrets printed.

| Service | Schema / Bucket | Same Project? | Table / Object | Accessible | Row Count | Expected Columns Verified | Notes |
|---|---|---|---|---|---:|---|---|
| **Auth** | `public` | Baseline | `profiles` | Yes | `15` | 10/10 (`id`, `email`, `role`, `status`, `suspended_at`, `full_name`, `username`, `bio`, `avatar_url`, `created_at`) | Confirms Auth `001` columns present |
| **Group** | `group_service` | Yes (`== Auth`) | `groups` | Yes | `4` | 6/6 | — |
| **Group** | `group_service` | Yes | `group_members` | Yes | `5` | 5/5 | — |
| **Group** | `group_service` | Yes | `group_invitations` | Yes | `13` | 8/8 | — |
| **Group** | `group_service` | Yes | `group_features` | Yes | `6` | 3/3 | — |
| **Group** | `group_service` | Yes | `group_rules` | Yes | `1` | 2/2 | — |
| **Group** | `group_service` | Yes | `storage_limits` | Yes | `1` | 4/4 | — |
| **Group** | `group_service` | Yes | `storage_admins` | Yes | `1` | 1/1 | — |
| **Group** | `group_service` | Yes | `location_cleanup_outbox` | Yes | `3` | 10/10 | `pending=0, review=0, failed=0` |
| **Location** | `location_service` | Yes (`== Auth, Group`) | `live_locations` | Yes | `2` | 8/8 | `active=2` |
| **Location** | `location_service` | Yes | `location_pins` | Yes | `1` | 7/7 | — |
| **Media** | `public` | Yes (`== Auth, Group`) | `media` | Yes | `10` | 10/10 | **`uuid_ids=10/10`, `uuid_group_ids=0/10`, `uuid_uploaded_by=0/10`** |
| **Media** | `public` | Yes | `group_profile_media` | Yes | `0` | 3/3 | Empty table |
| **Media** | Storage | Yes | Bucket `circle-up` | Yes | — | `public=false`, `file_size_limit=null`, `allowed_mime_types=null` | Private bucket; no bucket-level size/MIME cap |

### Catalog Metadata Limitation (`PGRST106`)

All four PostgREST service-role clients returned **`PGRST106`** when querying `information_schema.tables`. Therefore **PostgreSQL catalog metadata** (column types, CHECK/FK/UNIQUE constraints, indexes, triggers, function bodies, RLS policies, grants, Realtime publications, and `storage.objects` policies) **cannot** be read from Node via PostgREST.

### Read-Only SQL Queries for the Authorized DB Owner (Supabase SQL Editor — Zero Modifications)

```sql
-- 1. Columns, types, nullability, defaults across Auth/Group/Location/Media
SELECT table_schema, table_name, column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE (table_schema = 'public' AND table_name IN ('profiles', 'media', 'group_profile_media'))
   OR table_schema IN ('group_service', 'location_service')
ORDER BY table_schema, table_name, ordinal_position;

-- 2. Constraints (PK, FK, UNIQUE, CHECK) & indexes
SELECT n.nspname AS schema, c.relname AS table_name, con.conname, con.contype,
       pg_get_constraintdef(con.oid) AS definition
FROM pg_constraint con
JOIN pg_class c ON c.oid = con.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE (n.nspname = 'public' AND c.relname IN ('profiles', 'media', 'group_profile_media'))
   OR n.nspname IN ('group_service', 'location_service')
ORDER BY n.nspname, c.relname, con.conname;

SELECT schemaname, tablename, indexname, indexdef
FROM pg_indexes
WHERE (schemaname = 'public' AND tablename IN ('profiles', 'media', 'group_profile_media'))
   OR schemaname IN ('group_service', 'location_service')
ORDER BY schemaname, tablename, indexname;

-- 3. Functions & triggers (signatures, security definer, search_path)
SELECT n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) AS args,
       pg_get_function_result(p.oid) AS returns, p.prosecdef, p.proconfig
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname IN ('group_service', 'location_service')
   OR (n.nspname = 'public' AND p.proname IN ('acquire_profiles_admin_lock','assert_admin_action_allowed','suspend_profile_guarded','prevent_last_active_admin_loss'));

SELECT event_object_schema, event_object_table, trigger_name, action_timing, event_manipulation, action_statement
FROM information_schema.triggers
WHERE event_object_schema IN ('public', 'group_service', 'location_service', 'auth')
ORDER BY event_object_schema, event_object_table, trigger_name;

-- 4. RLS status, policies & table/function grants
SELECT n.nspname, c.relname, c.relrowsecurity, c.relforcerowsecurity
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind = 'r' AND ((n.nspname = 'public' AND c.relname IN ('profiles','media','group_profile_media'))
   OR n.nspname IN ('group_service', 'location_service'));

SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies
WHERE (schemaname = 'public' AND tablename IN ('profiles','media','group_profile_media'))
   OR schemaname IN ('group_service', 'location_service')
   OR (schemaname = 'storage' AND tablename = 'objects')
ORDER BY schemaname, tablename, policyname;

-- 5. Realtime publication & bucket config
SELECT pubname, schemaname, tablename
FROM pg_publication_tables
WHERE schemaname IN ('public', 'group_service', 'location_service')
ORDER BY pubname, schemaname, tablename;

SELECT id, name, public, file_size_limit, allowed_mime_types
FROM storage.buckets;
```

---

## 3. Location Developer Proposal Review (Task 3)

> **Availability note**: `services/location-service/docs/acceptance-plan.md` and `services/location-service/docs/proposed-location-schema.sql` are **not present** in `CircleUp-Group-gRPC` or on any fetched remote branch (`origin/feature/location` @ `370dea6`, `origin/develop` @ `5f688d4`). Review below evaluates the described SQL summary against the verified `location.service.js`, `pin.service.js`, `auth.middleware.js`, and read-only DB inventory above. **Do not apply the SQL or overwrite Location files.**

### Group-Side Compatibility Recommendations

1. **Column & RPC compatibility**: Existing `live_locations` (8 cols) and `location_pins` (7 cols) match `location.service.js`/`pin.service.js`. Confirm `delete_group_location_data(p_group_id uuid)` returns exactly `(deleted_live_locations_count, deleted_pins_count)` (via `.single()`), uses `SECURITY INVOKER` or `SECURITY DEFINER` with `SET search_path = ''`, and revokes execute from `PUBLIC, anon, authenticated` with explicit `GRANT EXECUTE ... TO service_role`.
2. **Upsert uniqueness & constraints**: `startLiveLocation` calls `.upsert(..., { onConflict: 'user_id,group_id' })` — requires `UNIQUE (user_id, group_id)`. Validate `expires_at > started_at` and coordinate bounds (`latitude` −90..90, `longitude` −180..180).
3. **Backend grants**: Because the proposal omits backend grants, **do not run it on a fresh DB without** `GRANT USAGE ON SCHEMA location_service TO service_role`, table grants matching `location.service.js`/`pin.service.js`, and RPC `EXECUTE` for `service_role`.
4. **Indexes**: Ensure `(group_id, is_active, expires_at)` on `live_locations`, `(user_id, is_active)` for `StopUserLocationSharing`, and `(group_id, created_at DESC)` on `location_pins`.
5. **RLS & Realtime authorization**: `auth.middleware.js` only validates the JWT at REST entry; if clients subscribe directly to Supabase Realtime, **RLS `SELECT` policies must check active account status AND current group membership** (not just `auth.uid()`), otherwise removed/suspended users keep receiving coordinates until token expiry.
6. **Account suspension / deletion & membership-generation race**:
   - Auth `StopUserLocationSharing` stops active rows at suspension/deletion time, but Realtime must independently revoke ongoing access and REST must reject suspended users promptly.
   - Add a **membership generation / `membership_id` or `joined_at` watermark** on `live_locations` and accept an optional generation/timestamp in `StopMemberLocation` so a delayed cleanup worker RPC cannot kill a **rejoined** member's new sharing session.

### Classification of the 9 Location Acceptance Scenarios

- **A — Safe read-only checks**: (1) Table/column/constraint metadata inspection via DB-owner SQL; (2) `service-auth.test.mjs` (**10/10** passing) & directional key validation; (3) empty/non-member `CheckMembership` authorization checks with synthetic non-existent UUID.
- **B — Controlled disposable-fixture tests (approval required)**: (4) Live-location start/update/read/stop on disposable `GROUP_A` + test accounts; (5) pin create/read/delete scoped to manifest `pin_ids`; (6) `StopUserLocationSharing` for a dedicated disposable test user (never an existing account).
- **C — Mocked or isolated-only (blocked on shared DB while common cleanup worker runs)**: (7) Member removal/group delete triggering `location_cleanup_outbox` + worker delivery (blocked until worker isolation verified); (8) cleanup retry/backoff/outage/lease-loss/migration `015` recovery; (9) destructive account deletion & Realtime revocation stress tests.

---

## 4. Media & Group Side-Effect Classifications (Tasks 4 & 6)

### Media (`uuid_ids=10/10`, `uuid_group_ids=0/10`, `uuid_uploaded_by=0/10`)
- Confirms `media.id` is UUID on all 10 legacy rows, while `media.group_id` and `media.uploaded_by` hold non-UUID strings (so the existing Postgres columns are text/varchar, not `uuid`). **Do not alter legacy rows.**
- Bucket `circle-up` is **private** (`public=false`), with no bucket-level size/MIME cap configured in `storage.buckets`.
- Keep `DeleteGroupMedia` disconnected from Group production workflows and keep `run-media-populated-acceptance.mjs` blocked against shared projects.

### Group `run-group-db-acceptance.mjs` Side-Effect Classification (Task 6)

| Check | Side Effects | Shared DB Status |
|---|---|---|
| Table/column/count baseline (`001`–`014`) | `SELECT` only | **A — Safe read-only** |
| `create_group`, add `MEMBER`, `ADMIN` CHECK rejection | Inserts synthetic `groups`/`group_members` rows | **B — Controlled write (approval + manifest required)** |
| `storage_admins`, `storage_limits`, `get_group_storage`, `group_features`, `group_rules`, `get_group_rules`, invitations | Inserts/updates scoped to manifest UUIDs | **B — Controlled write (approval + manifest required)** |
| Deleting `group_members` / deleting `groups` (migration `014` triggers) | **Enqueues `location_cleanup_outbox` rows that the running common `circleup-team-location-cleanup-worker-1` immediately polls!** | **C — BLOCKED on shared DB** until worker isolation is confirmed |
| Migration `015`, stale-lease, concurrent workers, outage recovery | Schema DDL / worker contention / failure injection | **C — Mocked / isolated only** (`group-hardening.test.mjs` covers unit logic; cannot prove live Postgres locking) |
