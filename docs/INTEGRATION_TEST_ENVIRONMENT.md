# Integration Testing Environment, Data & Migration Plan

Status: **PLANNING ONLY — NO RESOURCES PROVISIONED, NO MIGRATIONS APPLIED**
Last updated: 2026-12-24 (against `origin/develop` `8369cc8`, `feature/group-grpc-integration` `f812f9b`, and `origin/feature/auth-user` `4e6a1f7`)

---

## 1. Environment Comparison (Task 3)

Baseline hardware observation on this Windows dev laptop: **15.8 GB total RAM, 2.9 GB free RAM** (with Docker Desktop 29.10.1 and existing common containers running).

| Criterion | A. Shared Supabase + Disposable Fixtures | B. Dedicated Hosted Supabase Test Project(s) *(Recommended)* | C. Dedicated Local Supabase Docker Stack |
|---|---|---|---|
| **Service DB ownership** | Preserves per-service projects, but test writes share prod/dev tables & buckets | Preserves strict per-service isolation (`auth`, `group`, `location`, `media` projects or approved test schemas) | Single local stack or 4× stacks; collapses hosted project separation unless run 4× |
| **Available migrations** | Already applied on shared dev, though `location`/`media`/base `profiles` are absent from Git | Forces all owners to export & verify reproducible SQL DDL/policies into Git | Same missing-migration blocker — cannot boot cleanly until owners export DDL |
| **Supabase Auth & JWT** | Exact match | Exact match (GoTrue, `auth.getUser`, banned/suspended flows, email links) | Close match, slight version/config drift vs hosted Supabase |
| **Realtime support** | Exact match, risks broadcasting test events to active dev clients | Exact match, zero noise to shared clients | Works locally, extra containers & memory |
| **Storage & signed URLs** | Works, risks mutating shared `circle-up` bucket (legacy non-UUID rows exist) | Exact match; isolated `circle-up` bucket for destructive `DeleteGroupMedia` tests | Works via local storage-api; extra disk/RAM |
| **Cost** | \$0 incremental | \$0 on Free tier (limit: 2 active free projects/org; 4 isolated projects typically require 2 free orgs or 1 Pro org at \$25/mo + \$10/mo per extra Micro project — **confirm exact current pricing before approving**) | \$0 cloud cost, high local hardware cost |
| **Repeatable execution** | Poor — cleanup errors leave orphans next to legacy data | High — project reset/seed script per run; no legacy non-UUID rows | High once DDL exists, heavy startup/reset overhead |
| **Data isolation** | **Weak** — shared `media` bucket, shared Auth users, shared Realtime channels | **Strong** — completely separate credentials, DBs, buckets, JWT secrets | **Strong** — loopback only |
| **Cleanup & recovery** | Risky — `DeleteGroupMedia` / `DeleteGroupLocationData` cannot safely run broadly | Safe — delete/re-seed test project freely without affecting shared data | Safe — `docker volume rm` |
| **Windows Docker RAM** | Minimal extra RAM | Minimal extra RAM (only the 4 small Node microservices + TLS run in Docker) | **High risk** — a full local Supabase stack needs ~4–8 GB RAM (multiple Postgres/Kong/GoTrue/PostgREST/Realtime/Storage/Studio containers), exceeding this laptop's **2.9 GB free RAM** |

### Recommendation

**Option B — Dedicated Hosted Supabase Test Project(s)** (preferring **one isolated non-production test project per service owner** if free-tier org limits allow, or **one consolidated disposable test project using separate schemas `public`, `group_service`, `location_service`, and isolated `media`/`group_profile_media` + `circle-up` bucket strictly for CI/staging acceptance tests** — with **Option C** reserved only if a machine with ≥ 24–32 GB RAM becomes available).

Why Option B wins:
1. Matches real hosted Supabase Auth, JWT validation, Realtime WebSockets, and Storage signed URLs with zero hardware strain on this 15.8 GB (2.9 GB free) Windows laptop.
2. Keeps destructive tests (`DeleteGroupMedia`, `DeleteGroupLocationData`, account deletion, last-admin protection) **100% isolated** from shared dev data and legacy non-UUID `media` rows.
3. Enforces reproducible SQL migrations in Git as a prerequisite.
4. **Zero paid provisioning allowed without explicit approval** — start by checking whether a dedicated Free-tier test org/project suffices before approving any paid tier.

> **Cost & verified Free-tier limits summary** (Supabase Free tier, \$0/mo, no backups/PITR):
> - Up to **2 active free projects** per organization (paused projects do not count).
> - **500 MB** database (Nano compute, ~500 MB RAM), **1 GB** file storage (**50 MB** max file upload), **5 GB** DB egress + **5 GB** cached egress/mo.
> - **50,000 MAU**, **200 peak concurrent Realtime connections**, **2M Realtime messages/mo**, **500k Edge Function invocations/mo**.
> - **Inactivity rule**: automatically pauses after **7 days** of low activity (manual Dashboard restore required).
> - Full 4-project parity (4 dedicated hosted test projects) may exceed the 2-project Free cap unless split across free orgs or billed on Pro (\$25/mo + extra compute) — **no paid provisioning allowed without approval**.

### Single-Project Compatibility Evaluation: `CircleUp-Integration-Test` (Task 4)

Checked directly against every service's `src/config/supabase*.js` and middleware:

| Service | Schema & Bucket | Required Env Vars | JWT Verification Path | Collides in `public`? |
|---|---|---|---|---|
| **Auth** (`4e6a1f7`) | `public.profiles` + GoTrue `auth.users` | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_PUBLISHABLE_KEY` | `supabaseAuth.auth.getUser` | `profiles` only — **no collision** |
| **Group** (`8369cc8`) | `SUPABASE_SCHEMA=group_service` (configurable) | `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_SCHEMA`, `AUTH_SUPABASE_URL`, `AUTH_SUPABASE_PUBLISHABLE_KEY` | Separate `supabaseAuth` client → same GoTrue | No (`group_service` schema) |
| **Location** (`8369cc8`) | Hardcoded `schema: 'location_service'` | `SUPABASE_URL`, **`SUPABASE_KEY`** *(not `SUPABASE_SECRET_KEY`)* | `location-service/src/middleware/auth.middleware.js` calls `supabase.auth.getUser(token)` on its **own** client | No (`location_service` schema) |
| **Media** (`cf02df7`) | Default `public` (`media`, `group_profile_media`) + private bucket `circle-up` | `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | No JWT middleware yet (pending) | `media`, `group_profile_media` — **no collision** |

**Verdict**: **One dedicated Free-tier hosted project (`CircleUp-Integration-Test`, \$0/mo) IS technically compatible** for disposable synthetic-data integration testing across all four services — *with explicit caveats*:
1. **Logical-only ownership boundary**: the project's single `service_role` / secret key bypasses RLS across **all** schemas (`public`, `group_service`, `location_service`, Storage). Suitable strictly for disposable test data, **never** production or shared user data. (For production, keep separate per-service projects or least-privilege Postgres roles.)
2. **PostgREST exposed schemas**: `group_service` and `location_service` must be explicitly added in Dashboard → Settings → API → Exposed schemas.
3. **Auth + Location JWT parity**: because Location calls `supabase.auth.getUser(token)` on its own client, a single project works seamlessly out of the box (whereas multi-project deployments require Location to verify tokens against Auth's project).
4. **Compute & pause caveats**: Nano ~500 MB RAM / 500 MB DB / 1 GB Storage / 7-day auto-pause / zero backups.
5. **Incompatible if strict DB-credential isolation is required**: in that case, use **2 Free-tier projects** (e.g., Auth + Group in one, Location + Media in another — noting Location JWT verification must then be updated) or approved paid per-service projects.

### Exact Manual Setup Steps for `CircleUp-Integration-Test` (Do NOT Execute Until Approved)

1. In Supabase Dashboard (non-production org), create project **`CircleUp-Integration-Test`** on **Free** tier (\$0/mo) in a region near the dev team with a strong random DB password stored outside Git.
2. In **Settings → API → Exposed schemas**, add `group_service` and `location_service` alongside `public`.
3. In **Storage**, create private bucket **`circle-up`** (public access **OFF**).
4. Record the new project URL, publishable/anon key, and service-role/secret key in **local non-committed** integration `.env` files outside Git (confirm project ref **differs** from every existing shared project ref).
5. Apply exported SQL DDL strictly in the dependency order in Section 2 below (after Auth/Location/Media export missing base DDL).
6. Seed synthetic UUID test accounts and fixtures from Section 3 (zero real user data).
7. Run the proposed isolated Docker Compose stack with separate project name, network, non-conflicting ports, fresh 64-hex directional keys, and read-only TLS mounts.

---

## 2. Migration Audit & Dependency-Ordered Setup Plan (Task 4)

### Inventory of Migrations Currently in Git (Verified 2026-12-24)

| Service | Files in Git | Missing DDL / Dependencies (Do NOT Invent Tables) |
|---|---|---|
| **Auth** (`origin/feature/auth-user` @ `4e6a1f7`) | `001_add_profile_suspension_status.sql` (`ALTER TABLE public.profiles`), `002_last_admin_protection.sql` (triggers + `assert_admin_action_allowed`, `suspend_profile_guarded`) | **Missing**: base `CREATE TABLE public.profiles` (`id`, `email`, `role`, `full_name`, `username`, `bio`, `avatar_url`, `created_at`) + GoTrue trigger/RLS policies. Also note `4e6a1f7` has **two code blockers** (missing `withMediaServiceAuth` export in `grpc.auth.js`, and `GetUserDetails`/`CheckUserStatus` absent from `src/proto/auth.proto`). |
| **Group** (`origin/develop` @ `8369cc8`) | `001`–`014` applied/available in Git; `015_location_cleanup_review.sql` proposed (NOT applied) | Complete for `group_service` schema (`groups`, `group_members`, `group_invitations`, `storage_admins`, `storage_limits`, `group_features`, `group_rules`, `location_cleanup_outbox`, RPCs, triggers). Minor debt: migration `006` `expire_previous_invitation()` lacks explicit `REVOKE`; migration `012` checks optional `group_service.media_usage_by_group` view/table if present (currently unused because Group calls Media gRPC). |
| **Location** (`origin/develop` @ `8369cc8`) | **None in Git** | **Missing**: `location_service` schema DDL for `live_locations` (`user_id`, `group_id`, `latitude`, `longitude`, `is_active`, `started_at`, `expires_at`, `updated_at`, unique `(user_id, group_id)`), `location_pins` (`id`, `user_id`, `group_id`, `latitude`, `longitude`, `label`, `created_at`), RPC `location_service.delete_group_location_data(p_group_id)` returning `(deleted_live_locations_count, deleted_pins_count)`, RLS policies, and Realtime publication/authorization config. |
| **Media** (`origin/feature/media` @ `cf02df7`) | **None in Git** | **Missing**: `media` table (`id`, `group_id`, `uploaded_by`, `file_path`, `thumbnail_path`, `file_name`, `file_size`, `thumbnail_size`, `mime_type`, `created_at`), `group_profile_media` table (`group_id` PK, `media_id`, `updated_at`), private Storage bucket `circle-up`, and bucket/table RLS policies. Confirm strict UUID types (no legacy short string IDs). |

### Dependency Order for Clean Environment Bootstrap

1. **Supabase Auth & base Auth schema** (Auth owner): export and apply base `public.profiles` DDL + RLS + GoTrue signup trigger, then `001_add_profile_suspension_status.sql`, then `002_last_admin_protection.sql`.
2. **Group schema** (Group owner): apply `001` through `014` in order against `group_service` schema; apply `015_location_cleanup_review.sql` **only after explicit approval**.
3. **Location schema** (Location owner): export and apply `location_service` schema, `live_locations`, `location_pins`, `delete_group_location_data(p_group_id)`, RLS, and Realtime policies (no cross-DB FK to Group; cross-service auth enforced via gRPC).
4. **Media schema & storage** (Media owner): export and apply `media`, `group_profile_media` (strict UUID columns), private `circle-up` bucket, and storage policies.
5. **TLS & directional service keys**: distribute public `circleup-ca.pem`, per-service certs (`group.crt`, `location.crt`, `media.crt`, `auth.crt`), and fresh mutually distinct 64-hex directional keys via local secret files outside Git (never reuse the compromised legacy `AUTH_SERVICE_GRPC_KEY`).
6. **Seed synthetic UUID fixtures** (below) and run smoke tests before acceptance matrix execution.

---

## 3. Disposable Synthetic Test Fixtures (All Strict UUIDs — Zero Real User Data)

> **Schema accuracy note**: `group_service.group_members.role` only allows `'OWNER'` and `'MEMBER'` (per `001_create_group_tables.sql`). There is **no `'ADMIN'` group role**. Admin privileges exist in two distinct places: (a) global app admin in Auth `public.profiles.role = 'admin'` (for suspension/reactivation/last-admin guard) and (b) global storage admin allowlist in `group_service.storage_admins` (migration `012`).

| Fixture Key | Type / Table | Purpose & Key Attributes |
|---|---|---|
| `USER_OWNER` | Auth user + `public.profiles` | Active standard user (`status='active'`); `OWNER` of `GROUP_A` and `GROUP_B`. |
| `USER_APP_ADMIN_1` | Auth user + `public.profiles` | Active global admin (`role='admin'`, `status='active'`); also seeded in `group_service.storage_admins` for storage-limit tests. |
| `USER_APP_ADMIN_2` | Auth user + `public.profiles` | Second active global admin (`role='admin'`, `status='active'`) so suspending/deleting one admin still leaves ≥ 1 active admin (and testing last-admin protection once `USER_APP_ADMIN_1` is suspended). |
| `USER_MEMBER` | Auth user + `public.profiles` | Active standard user; `MEMBER` of `GROUP_A` only (used for live sharing, pins, uploads, removal/leave). |
| `USER_SUSPENDED` | Auth user + `public.profiles` | Initially `active` (joins `GROUP_A`, starts live sharing), then suspended via Auth workflow (`status='suspended'`, `suspended_at` set, GoTrue ban). |
| `USER_NON_MEMBER` | Auth user + `public.profiles` | Active standard user; belongs to **no** groups (negative authorization checks). |
| `GROUP_A` | `group_service.groups` + `group_members` | Primary populated group (`OWNER=USER_OWNER`, `MEMBER=USER_MEMBER`, `MEMBER=USER_SUSPENDED`). |
| `GROUP_B` | `group_service.groups` + `group_members` | Control/isolation group (`OWNER=USER_OWNER`) — must remain untouched when deleting `GROUP_A` media/locations or stopping `GROUP_A` member sharing. |
| `GROUP_A_FEATURES` | `group_service.group_features` | Explicit rows: e.g., `MEDIA_UPLOAD=true`, `LOCATION_SHARING=false` (or team-agreed feature keys matching `^[A-Z][A-Z0-9_]{0,63}$`). |
| `GROUP_B_FEATURES` | `group_service.group_features` | Empty / opposite feature flags (`MEDIA_UPLOAD=false`) to verify per-group isolation and missing-key default `false`. |
| `GROUP_A_RULES_LIMITS` | `group_service.storage_limits` + `group_rules` | `storage_limits.limit_bytes = 5242880` (5 MB) + boundary test row (`9007199254740991` / `0` for `int64` string precision); `group_rules.max_image_bytes = 1048576` (1 MB). |
| `INVITE_PENDING_A` | `group_service.group_invitations` | `status='PENDING'`, `invite_type='EMAIL'`, synthetic recipient (`test-invite@example.invalid`), `expires_at = now() + interval '7 days'`. |
| `INVITE_LINK_A` | `group_service.group_invitations` | `status='PENDING'`, `invite_type='LINK'`, synthetic `token_hash`, `recipient IS NULL`. |
| `LOC_LIVE_A_MEMBER` | `location_service.live_locations` | `group_id=GROUP_A`, `user_id=USER_MEMBER`, `is_active=true`, valid synthetic coords, `expires_at = now() + 1h`. |
| `LOC_LIVE_A_SUSPENDED` | `location_service.live_locations` | `group_id=GROUP_A`, `user_id=USER_SUSPENDED`, `is_active=true`, `expires_at = now() + 1h`. |
| `LOC_LIVE_B_OWNER` | `location_service.live_locations` | `group_id=GROUP_B`, `user_id=USER_OWNER`, `is_active=true` (isolation control). |
| `LOC_PIN_A` | `location_service.location_pins` | `group_id=GROUP_A`, `user_id=USER_MEMBER`, label `"Test Pin A"`. |
| `LOC_PIN_B` | `location_service.location_pins` | `group_id=GROUP_B`, `user_id=USER_OWNER`, label `"Control Pin B"`. |
| `MEDIA_1` | `media` + `circle-up` bucket | Synthetic 1×1 PNG + WebP thumbnail uploaded by `USER_MEMBER` into `GROUP_A` (tests non-empty `thumbnail_url`). |
| `MEDIA_2` | `media` + `circle-up` bucket | Synthetic 1×1 PNG, `thumbnail_path=NULL` uploaded by `USER_OWNER` into `GROUP_A` (tests empty `thumbnail_url`). |
| `MEDIA_3` | `media` + `circle-up` bucket | Synthetic 1×1 PNG uploaded by `USER_OWNER` into `GROUP_B` (cross-group rejection + deletion isolation control). |
| `PROFILE_MEDIA_A` | `group_profile_media` | `group_id=GROUP_A`, `media_id=MEDIA_1`. |
| `OUTBOX_JOBS` | `group_service.location_cleanup_outbox` | Generated organically by deleting test membership (`StopMemberLocation`) and deleting disposable `GROUP_A` (`DeleteGroupLocationData`). |

*(No real emails, real coordinates, real user IDs, or production/dev media copied.)*

---

## 4. Migration `015` & Cleanup Worker Verification Plan (Task 6)

Reviewed against merged `origin/develop` `8369cc8` (`014_location_cleanup_outbox.sql`, `015_location_cleanup_review.sql`, `locationCleanup.js`). **Do NOT apply migration `015` without explicit approval.**

### Review Findings

1. **`014` `CHECK` constraint vs `015` `unsupported_operation` branch**: `014` enforces `operation IN ('DeleteGroupLocationData', 'StopMemberLocation')` at table level. Therefore, `015`'s `unsupported_operation` review path is **defense-in-depth** (protects if a future migration widens the `CHECK` before workers upgrade, or when unit-tested with mocked jobs).
2. **Stale-lease & concurrency safety**: `claim_location_cleanup()` uses `FOR UPDATE SKIP LOCKED` with a 60 s lease and fresh `lease_token = gen_random_uuid()`. Both `finish_location_cleanup()` and `review_location_cleanup()` require `WHERE id = p_id AND lease_token = p_lease AND finished_at IS NULL`, so a slow worker whose lease expired returns `'lease lost'` (`false`) without clobbering a newer worker's state.
3. **SECURITY DEFINER / permissions**: `015` sets `SET search_path = ''`, explicitly `REVOKE ALL ... FROM PUBLIC, anon, authenticated`, and `GRANT EXECUTE ... TO service_role` on both `review_location_cleanup(uuid, uuid, text)` and `claim_location_cleanup()`.
4. **Throughput nuance**: When `015`'s `claim_location_cleanup()` routes a row to `'review'`, it returns 0 rows, so `locationCleanup.js` sleeps 2 s before polling again (acceptable for rare review rows; worth noting if bulk backfills ever happen).
5. **Retry/backoff schedule**: Attempts 1–7 reschedule with `least(600, 5 * 2^least(attempts - 1, 7))` seconds (5s, 10s, 20s, 40s, 80s, 160s, 320s); attempt 8 marks `outcome = 'failed'`, `finished_at = now()`, `last_error = 'delivery_failed'`.
6. **Remaining race risk (membership generation)**: `claim_location_cleanup()` checks `EXISTS (SELECT FROM group_service.group_members ...)` at **claim time only**. If a user leaves → job claimed while absent → user rejoins and resumes sharing → stale `StopMemberLocation` reaches Location, Location will stop the **new** session's sharing. Mitigation requires Location to store a membership generation / `membership_id` or `joined_at` watermark on `live_locations` and reject older stop requests (plus immediate access revocation while cleanup is pending).

### Disposable-DB Verification Steps (After Approval)

1. **Pre-check**: Confirm `014` is installed and no unreviewed jobs exist.
2. **Apply `015`** (in SQL editor as schema owner) and confirm `pg_proc` permissions show only `service_role` execute.
3. **Unsupported operation review state**: Unit-tested (`group-hardening.test.mjs`, passing); in disposable DB, test `review_location_cleanup(id, lease, 'unsupported_operation')` directly or temporarily widen a disposable copy's `CHECK`, confirm `outcome='review'`, `attempts` stays `0`, `lease_token IS NULL`, `last_error='unsupported_operation'`, and Location gRPC is never called.
4. **Transient failure & recovery**: Stop disposable Location container → remove `USER_MEMBER` from `GROUP_A` → confirm `attempts` increments (`1`, `2`, ...) with exponential `available_at` backoff → restart Location → confirm next attempt sets `outcome='done'` and `live_locations.is_active=false`.
5. **Permanent failure**: Keep Location stopped until attempt 8 → confirm `outcome='failed'`, `finished_at IS NOT NULL`, `last_error='delivery_failed'`.
6. **Stale lease protection**: Claim a job (`attempts=1`, `lease_1`), advance `available_at` to `now()` in disposable DB, run second `claim_location_cleanup()` (`attempts=2`, `lease_2`), call `finish_location_cleanup(id, lease_1, true)` → must return `false`; call with `lease_2` → must return `true`.
7. **Concurrent workers**: Start 2 worker instances against disposable DB with 2 queued jobs → verify `SKIP LOCKED` assigns distinct jobs with zero duplicate simultaneous leases.
8. **Idempotent cleanup**: Call `StopMemberLocation` and `DeleteGroupLocationData` twice → second call succeeds (`stopped_count=0` / `deleted_*_count=0`).
9. **Rollback limitations**: `DROP FUNCTION IF EXISTS group_service.review_location_cleanup(uuid, uuid, text);` and restore `014`'s `claim_location_cleanup()` + `REVOKE`/`GRANT`. **Limitation**: rows already transitioned to `outcome='review'` are **not** automatically re-queued; operators must inspect and manually re-enqueue only verified jobs.
