# CircleUp demo recovery | 29–30 December 2026

Baseline `15e8a75` on `develop` in CircleUp-Team. Older Group release reports describe different workspaces. Keep both recovery stashes unapplied.

| Feature | Status | Evidence and next check |
|---|---|---|
| Auth and profiles | None | Two real fixture logins, profile matches and browser sign-outs passed. Expired-token check outstanding. |
| Group REST and membership | Done | Phase 5.1 deployed `circleup-group-service:phase51-storage` (`6e51d1ff0f44`): `/health` `200`, list/members (`2`), storage `usage_available=true` (`379` used, `104857600` limit, `104857221` available), unauth/bad-JWT `401`. |
| Group gRPC key rules | None | JWT forwarding, mismatch, invalid and duplicate keys verified. Lifecycle path excluded. |
| Location and realtime | Done | Phase 5.1 verified `POST /location/start` (`200`), `PATCH /location/update` (`200`), member `GET /location/live/:groupId` (`200`, updated coords), unauth/bad-JWT (`401`), spoofed `userId` (`404`, owner row intact), `POST /location/stop` (`200`), and `0` active rows in DB. Pin `0.0123, -0.0457` verified in Android Chrome. |
| Cleanup worker | Done | Phase 6.1 recreated worker (`0c1605c8a9ed`, `circleup-group-service:phase61-gen`, `restarts=0`) with matching `GROUP_TO_LOCATION_GRPC_KEY` and no deprecated `AUTH_SERVICE_GRPC_KEY`. Non-mutating TLS/auth probe against `location-service:50053` returned `INVALID_ARGUMENT (3)` (good key) / `UNAUTHENTICATED (16)` (bad key). Outbox `3` `done`, `0` open. |
| Media | None | Upload, list, signed retrieval, byte comparison, and Group-to-Media gRPC GetGroupStorageUsage (379 bytes) verified. In Android Chrome, Media API/vault showed 379 B (1 item); thumbnail <img> stayed unloaded due to emulator Wi-Fi reporting no external internet. |
| Messaging REST, receipts, typing and sockets | Done | Phase 7 cut over `messaging-service` (`51b7f3e62fcf`, `circleup-messaging-service:phase7-rls`, healthy) onto dedicated `messaging_app` (`rolbypassrls=f`, `is_super=f`, 13 active RLS policies, zero pool leak, `schema_migrations`/DDL/`DELETE` denied). `/health` & warm `/ready` `200`, direct `2`, group `3`, Socket.IO reconnect `true`. |
| Member React app | Done | Desktop Chrome, 390×844 Chrome, Android 15 Chrome verified core flows; Phase 7 replaced `PlaceholderCallModal.jsx` with `LiveKitCallModal.jsx` (`livekit-client@2.26.3`, lint `0` errors, tests `10/10`, build `exit 0`). Password-form submission still awaits private synthetic password. |
| Admin portal | Deferred | Vite starter screen only. Exclude from demo. |
| Group calling and LiveKit | Tested | Phase 7.1 deployed `livekit-wss` TLS/WSS proxy (`f83a9681ec67`, `wss://localhost:17443`, TLS 1.3, 0 canary leaks), applied Group `017`, deployed Auth (`5f283a2194ff`, `CheckUserStatus` allows `group-service`) & Group (`6ddb9cbd03f4`, `LIVEKIT_ALLOWED_GROUP_IDS=b2bca04b-...`, `VIDEO_CALLS=t` fixture-only, `398a0d95-...` denied `403`, `42` webhooks `204` / `0` `404`). Desktop SPKI-pinned Chrome E2E passed voice (`17641/36122` audio) & video (`12198/36650` audio, `54/61` video), `0` orphan sessions. Pending: OS Root CA trust, Auth `003` shared apply, Android ICE LAN/TURN approval. |
| Shared Redis presence | Done | Phase 9.1 deployed dedicated Messaging Redis (`817669243f2e`, `circleup-messaging-redis-messaging-redis-1`, `redis@sha256:7f7d30b7...`, `noeviction`, `192 MiB` cap, zero host ports, `NOAUTH`) and recreated only `messaging-service` (`9d36ab2cf46c`, `circleup-messaging-service:phase91-redis`, `MESSAGING_REDIS_ENABLED=true`, `restarts=0`, ships second-member group sync RLS `42501` fix). `/health` `200`, `/ready` `200` (`database: UP`, `redis: UP`), Socket.IO join `onlineCount=2`, `redisPresenceKeyCount=2`, `cu:msg:rl:*` & `cu:msg:presence:*` live. Disposable PG18+Redis 7 E2E: **`28/28`**. Live `POST /conversations/group/:id` second-member write test deferred pending fixture-write approval. |
| APISIX and etcd | Deferred | Separate Compose and config present. No running gateway or verified routes. |
| Five-service Compose | Done | All five rebuilt, healthy and bound to localhost with internal gRPC. |

## Master Tracker evidence

Only existing CircleUp_2_Day_Tracker.xlsx master IDs are used. The table reflects the latest cutover. Earlier recovery notes are historical.

| ID | Task | Status | Evidence / next action |
|---|---|---|---|
| CU-03 | Common Docker Compose definitions | Done | `docker compose config --quiet` (post-rotation) and `+ compose.cleanup.yaml` overlay exit `0`. Five services on IPv4-only `circleup-network` (`172.20.0.0/16`), localhost-only HTTP (`127.0.0.1:5000/5001/3002/5004/5005`), internal gRPC (`50051`–`50054`), read-only TLS mounts, `LIVEKIT_ENABLED=false`. |
| CU-04 | Reconcile service environment variables | Done | All 5 `.env` files match project `mrvfopnureooienbeumr`. Messaging Session pooler IPv4 + `PG_SSL=true` + `db.js` startup `options` verified live (`SELECT 1 = 1`); all 5 Supabase API checks `HTTP 200`; deprecated `AUTH_SERVICE_GRPC_KEY` absent. Note: `NODE_EXTRA_CA_CERTS` is set via `docker-compose.override.yml` inside Docker (pass explicitly for host-side Node). |
| CU-05 | Reconcile exposed credentials securely | Done | Phase 2.5 rotated both exposed Messaging keys + DB password + shared `sb_secret_` replacement; Phase 6.1 reconciled `location-cleanup-worker` (`0c1605c8a9ed`) onto matching `GROUP_TO_LOCATION_GRPC_KEY` and removed deprecated `AUTH_SERVICE_GRPC_KEY` (absent from all 5 `.env` files and worker runtime env). Non-mutating probe `3`/`16` passed. Historical inactive rollback snapshots retained; never reuse old keys. |
| CU-06 | Rebuild latest five service images | Done | All five builds completed; Phase 6.1 added `circleup-group-service:phase61-gen` (`cb471a00f293`) and `circleup-location-service:phase61-gen` (`d5deb8c46d63`) with rollback tags `phase51-storage-6174d501ebe2` and `phase4-acef75bae02e`. |
| CU-07 | All five services healthy together | Done | All five simultaneously healthy (`HTTP 200`, `restarts=0`). Phase 6.1 replaced Group (`25c4a6363691`), Location (`8daf2b94b98e`), and worker (`0c1605c8a9ed`); Auth (`b91a3f5770ec`), Media (`2dcfe2a47111`), and Messaging (`812e78d91368`) unchanged. |
| CU-08 | TLS and directional service auth implementation | Done | Offline tests passed; all 10 directional 64-hex pairs re-verified distinct/matched post-rotation; 4 host TLS cert dirs verified present. |
| CU-09 | Current TLS, CA and gRPC acceptance | Done | All 11 directional gRPC paths verified over TLS/CA/SAN with distinct 64-hex keys, actor mismatch/allowlist/wrong-key/duplicate-metadata checks. Phase 9.2.2 completed live Auth→Group (`v1`/`v2`/`v3`), Auth→Messaging (`v1`/`v2`/`v3`), and live Auth→Location `StopUserLocationSharing` (`ACCOUNT_DELETION`, **`stopped_count=1`**, `0` remaining active rows, unrelated rows intact). Note: optional durable Auth→Location outbox destination remains `enabled=false`. |
| CU-14 | Supabase Auth and PostgreSQL integration | Done | Both fixture users logged in through Auth and Chrome, /me matched both IDs and PostgreSQL persisted the five ordered messages and receipts. |
| CU-15 | Group migration 015 review and application status | Done | Phase 6.1 quiesced worker/Group/Location, verified `3` `done`/`0` open/`0` leased/`0` active txns, applied Group `015_location_cleanup_review.sql` and Location `001_add_membership_generation.sql` (`lock_timeout='5s'`), verified `review_location_cleanup`, `unsupported_operation` guard, restricted grants, nullable `membership_id` columns/indexes (`4/4` live + `2/2` pins remain `NULL`, no backfill), and deployed coordinated Group/Location/worker (`LOCATION_ENFORCE_MEMBERSHIP_GENERATION=false`). Isolated PG18 rehearsals passed. |
| CU-16 | Group migration 016 and Messaging schema audit | None | Group `016` + `017`, Messaging `001–004` (ledger `4` rows), Auth `003` (`lease_token` fencing) **Applied**; Gates A–E passed. **Phase 9.3.2 (2026-12-30)**: Authenticated CircleUp Member App UI voice + video **PASSED** Desktop Chrome ↔ Android 15 emulator Chrome 124 (Owner-started voice, Member-started video, bidirectional RTP/decoded frames, `loss=0`, `audioPaused=0` after `LiveKitCallModal.jsx` fixes, all `12/12` mic/cam toggles, `401`/`403` authz, leave/rejoin, Owner-only end, `ACTIVE_ROOMS=0`, `open_calls=0`, Android perms restored). Kept **None** until remaining items close (automated deleted-user `group_members` cleanup, physical Android phone / native APK, Supavisor `pg_stat_ssl=f`, legacy Location `NULL` rows). |

## Recovery sequence

Keep LiveKit disabled. Existing offline suite passed 44 tests with localhost access. The Member App in-memory build passed. Preserve current container state until separately authorized. Use Team only and resolve old workspace mounts before cutover. After startup clearance check five health probes, then rehearse login, membership, location, media and conversation history with approved accounts. Obtain write approval before mutations. No migration or rollback scripts as part of verification.

### Phase 2.5 decision — HOLD (migration approval + Docker cutover approval)

- **Credentials**: Both `MESSAGING_TO_AUTH_GRPC_KEY` and `MESSAGING_TO_GROUP_GRPC_KEY` replaced with independent CSPRNG 64-hex keys across `messaging-service/.env`, `auth-user-service/.env`, and `group-service/.env`. All 10/10 directional pairs verified distinct/matched; other 8 pairs and unrelated settings preserved; deprecated `AUTH_SERVICE_GRPC_KEY` absent. All 4 backend services share the verified replacement `sb_secret_` key (`len=41`, `HTTP 200` on Auth admin, Group, Location, Media DB + Storage); Messaging publishable key `HTTP 200` on `/auth/v1/settings`.
- **PostgreSQL auth & `db.js`**: `psql 18.4` authenticated over IPv4 Session pooler (`aws-0-ap-northeast-1.pooler.supabase.com:5432`, `PGSSLMODE=verify-full` with `.env.supabase-ca.pem`, `timeout=30s`): `SELECT 1 = 1`, DB `postgres`, role `postgres` (`rolbypassrls=t`, `rolcreatedb=t`, `rolcreaterole=t`, `cur_can_create_schema=t`), `PostgreSQL 17.12`. `pg_stat_ssl=f` reflects internal Supavisor→Postgres hop (normal). Supavisor accepted `db.js` startup option `-c search_path=messaging_service` (`exit 0`, `schemas={}` because schema absent). `messaging_app` role does not exist.
- **Migration status (catalog-verified; no migration ledger tables exist)**:
  - **Applied**: Auth `001`, Auth `002` (`17` profiles, `1` active admin), Group `014` (`3` done outbox rows, `0` open).
  - **Not applied**: Group `015`, Messaging `001`, Messaging `002`, Group `016` (optional while `LIVEKIT_ENABLED=false`).
- **Docker & network**: `docker compose config --quiet` exited `0` post-rotation. `circleup-network` is bridge **`IPV6: false`** (`172.20.0.0/16`). Cutover not executed; awaiting approval to apply pending migrations (`015` + Messaging `001`/`002`; optional `016`) and execute Phase 3 container cutover (retiring stale pre-rotation copies in `CircleUp-Group-gRPC` containers).

### Phase 2.4 decision — HOLD

- **Messaging DB endpoint updated**: `services/messaging-service/.env` (`mtime=2026-12-29T09:02:36.506Z`) now targets **Supabase Session pooler** (`aws-0-ap-northeast-1.pooler.supabase.com:5432`, username `postgres.mrvfopnureooienbeumr`, dbname `postgres`, project ref matches all 5 services, percent-encoded pw `raw_len=17`, no unescaped specials, no SSL URI overrides, `PG_SSL=true`).
- **Password-free Session pooler probe**: DNS resolved **IPv4-only** (`35.79.125.133`, `52.68.3.1`, `54.64.190.72`, `AAAA=[]`), resolving the Docker IPv4 bridge vs IPv6 direct-endpoint issue. TCP connected (`500ms`, IPv4), `SSLRequest` returned `"S"`, and TLS 1.3 `verify-full` passed (`authorized=true`, `TLS_AES_256_GCM_SHA384`, SAN `DNS:*.pooler.supabase.com, DNS:*.pooler.supabase.co`, issuer `Supabase Intermediate 2021 CA` under `.env.supabase-ca.pem`, `915ms`).
- **Authentication & migrations**: Held because no confirmation was given that the screenshot-exposed DB password was replaced (`raw_len` still `17`). No `SELECT 1` or catalog queries ran; Auth `001`/`002`, Group `014`/`015`/`016`, and Messaging `001`/`002` remain **`Unverified`**. Note `NODE_EXTRA_CA_CERTS` is unset in `.env` (override sets it in Docker), and `db.js` uses `connectionTimeoutMillis: 5_000` and startup `options: "-c search_path=messaging_service"`.
- **Credentials**: All 10 directional 64-hex pairs valid, matched, and mutually distinct; deprecated `AUTH_SERVICE_GRPC_KEY` absent. `auth-user-service/.env` and `group-service/.env` remain unchanged (`2026-12-29T06:24:25Z`), so `MESSAGING_TO_AUTH_GRPC_KEY` and `MESSAGING_TO_GROUP_GRPC_KEY` still await owner-authorized rotation alongside the DB password and `P1` (`len=41`) privileged Supabase key confirmation.
- **Compose & Phase 3 prep**: Both `docker compose config --quiet` and `+ compose.cleanup.yaml` exit `0`. Exact build/recreate/health/DNS/10-path-gRPC/Messaging checks prepared without executing cutover. Preserve `circleup-group-service:1.0.0` (`8047dd833338`) before rebuilding `group-service` because `location-cleanup-worker` shares that tag.
- **Gate**: **HOLD** pending DB password rotation confirmation, read-only `SELECT 1` + migration catalog check, authorized rotation of the 2 exposed Messaging gRPC keys, privileged key confirmation, and Phase 3 cutover approval.

### Phase 2.3 decision — HOLD

Phase 2.3 completed offline, DNS/TCP/TLS (password-free), Compose, and credential-consumer checks without rotating credentials, running migrations, touching containers, or retrying authenticated PostgreSQL login.

- **Git / workspace**: `develop` @ `15e8a75` (clean tracked tree); untracked `docker-compose.override.yml`, `docs/TWO_DAY_RECOVERY.md`, and `tests/db_tls_diag.mjs` (contains `rejectUnauthorized: false` — do not rely on it) preserved; both recovery stashes preserved. Older docs (`AGENTS.md`, `PROJECT_STATUS.md`, `TASKS.md`, `INTEGRATION.md`) still reflect 2026-12-24/26 `CircleUp-Group-gRPC` snapshots.
- **Messaging DB config**: `MESSAGING_DATABASE_URL` is valid, percent-encoded (`raw_len=17`, no unescaped specials, no `sslmode` overrides), `PG_SSL=true`, project ref `mrvfopnureooienbeumr` matches all 5 services, and `.env.supabase-ca.pem` (`Supabase Root 2021 CA`, valid to 2031-04-26) exists and is gitignored. However, it still points to the **direct IPv6-only endpoint** (`db.mrvfopnureooienbeumr.supabase.co:5432`, username `postgres`). Host Windows reaches IPv6 TCP (`173ms`) and passes TLS 1.3 `verify-full` (`861ms`, `authorized=true`, SAN matched), but Docker Desktop bridge networks are typically IPv4-only — switch to the exact Supabase **Session pooler** URI (`*.pooler.supabase.com:5432`, `postgres.<project-ref>`) from the dashboard after rotating the exposed password. Verify whether Supavisor accepts `db.js`'s startup `options: "-c search_path=messaging_service"`; note `db.js` also sets `connectionTimeoutMillis: 5_000`.
- **Migrations & Messaging schema**: Auth `001`/`002`, Group `014`/`015`/`016`, and Messaging `001`/`002` exist in Git and all remain **`Unable to verify`** (authenticated DB retry held pending password rotation confirmation). Static check confirms `001` enables RLS on all 5 tables with zero policies and grants DML only to `service_role`, while `002` defines `send_message_tx` as `SECURITY INVOKER` and grants `EXECUTE` conditionally to `service_role` and `messaging_app`.
- **Credentials**: Awaiting explicit owner authorization to replace (1) Messaging DB password (all consumers of the `postgres` role), (2) `MESSAGING_TO_AUTH_GRPC_KEY` (Messaging `auth.client.js` ↔ Auth `grpc.auth.js` / `grpc.server.js`), and (3) `MESSAGING_TO_GROUP_GRPC_KEY` (Messaging `group.client.js` ↔ Group `grpc.auth.js` / `grpc.keys.js` / `location.client.js`). Remaining 8 directional 64-hex pairs are distinct and matched; deprecated `AUTH_SERVICE_GRPC_KEY` is absent. All 4 backend `.env` files now share the same `len=41` privileged Supabase key (`G6`; differs from Phase 6's `len=42` note); confirm post-exposure rotation and cleanup worker / running container copies.
- **Compose & containers**: `docker compose config --quiet` and the `+ compose.cleanup.yaml` overlay both exit `0`; 4 host TLS cert dirs verified present; `LIVEKIT_ENABLED=false`. Running/restarting Auth (`restarts=251`), Group (`restarts=253`), Media (`0.0.0.0:5004`, `127.0.0.1:50054`), and Location (`0.0.0.0:5000`) still originate from `CircleUp-Group-gRPC`; only `circleup-team-location-cleanup-worker-1` originates from `CircleUp-Team`. No Messaging container exists yet.
- **Phase 3 gate**: **HOLD** until exposed credentials are rotated (with owner authorization), Session pooler URI is configured and verified via authenticated `SELECT 1` + read-only catalog checks, and cutover ownership of `CircleUp-Group-gRPC` containers (and ports `5000`/`5004`) is approved.

### Phase 2.2 decision ? HOLD

One verify-full connection attempt with read-only startup settings returned ConnectionTimeout without a server authentication error. No SQL ran. A separate TLS-only probe resolved IPv6 and validated the server certificate and hostname using the official Supabase CA. A client-side endpoint match does not confirm a database session. No object can be declared missing from this result.

| Migration in Git | Deployed state | Catalog evidence still required |
|---|---|---|
| Auth 001 | Unable to verify | public.profiles status, default, suspension timestamp and status constraint |
| Auth 002 | Unable to verify | Four admin guard functions, two enabled triggers and grants |
| Group 014 | Unable to verify | Cleanup outbox, due index, enqueue triggers, claim and finish RPCs, RLS |
| Group 015 | Unable to verify | Review RPC, replacement claim guards and execute permissions |
| Group 016 | Unable to verify | Call tables, one_open_call partial unique index, three functions, two triggers, RLS and restricted grants |
| Messaging 001 | Unable to verify | Five tables, six explicit indexes, unique and check constraints, RLS and ledger |
| Messaging 002 | Unable to verify | Exact send_message_tx signature, invoker mode, implementation, grants and ledger |

Security gate: obtain approval from the database owner to replace the exposed login password, inventory every consumer of that role and update private configuration together. Coordinate separate new MESSAGING_TO_AUTH_GRPC_KEY and MESSAGING_TO_GROUP_GRPC_KEY values with Messaging, Auth and Group. Retire old copies, restrict screenshot access and review access logs. No other directional replacement follows from this screenshot alone. The earlier privileged-key review remains open.

Only after remediation, retry read-only verification with a suitable timeout and test the actual runtime role. Check SELECT 1, current database, role, effective search path and database transport. Compare the catalog and deployment records before deciding on any DDL. Do not run migrations as a discovery mechanism.

Conditional order for later owner review, only for verified gaps

- Auth requires public.profiles before 001 then 002. Audit existing status values and last-admin trigger dependencies.
- Group requires groups, group_members and prior feature migrations. Verify 014 before 015. The worker calls claim, review and finish. Missing review can fall back to a failed finish and retries. 015 replaces claim and adds review without backfilling rows. Later claims can close existing jobs for review when identity is present or an operation is unsupported. A function rollback cannot undo those outcomes. Preserve previous definitions and grants.
- Review 016 separately after earlier Group migrations. It uses groups, group_members, group_features, membership generations, UUID generation and voice/video flags. It adds empty call tables without rewriting existing memberships. Group deletion can later null the session group reference. Dropping call tables loses call history. Keep LiveKit disabled.
- Messaging 001 precedes 002. Verify conversations, conversation_participants, messages, message_receipts and user_conversation_state. Check uniqueness on conversation and seq, and separately on conversation, sender and client message ID. Verify FOR UPDATE serialization, sequence increment, deduplication and unread_count updates in the function body without calling it. Inspect actual index definitions and policy applicability. Down scripts may remove stored data and are not a verification tool.

### Phase 2.1 local configuration

Canonical Auth to Group verified before alias removal. Five ignored files retain unrelated settings. Old containers and their runtime credentials are unchanged. Coordinate Group, Location and cleanup worker cutover.

The local override restricts HTTP ports 5001, 3002, 5000, 5004 and 5005 to loopback. Remote devices cannot use those publications directly. The four internal gRPC listeners use all container interfaces on Auth 50051, Group 50052, Location 50053 and Media 50054. Messaging HTTP and Socket.IO share 5005. All five services join circleup-network. These checks describe the merged model, not running containers. Launching with only the base file omits the restrictions.

### Project decision

Preserve all URLs. Current configuration points to one existing Supabase project for Auth, Group, Location and Media, and for Messaging JWT validation. Matching origins do not prove owner authorization or successful database access. The architecture permits separate projects. The earlier report mistook string inequality for project separation.

| Service | Expected ownership and evidence |
|---|---|
| Auth | Supabase Auth identities and public.profiles per Auth migrations. |
| Group | SUPABASE_SCHEMA selects group_service. Its Auth client separately uses AUTH_SUPABASE_URL. |
| Location | Loader explicitly selects location_service. The environment template alone does not change it. |
| Media | None | Upload, list, signed retrieval and byte comparison passed. Group usage unavailable. |
| Messaging | messaging_service on the existing approved PostgreSQL database. The owner selected the shared project and the direct database hostname matches it. docs/messaging/architecture.md lines 130–140 allow shared staging and separate production hosting. |

The local privileged value is shared under Auth SUPABASE_SERVICE_ROLE_KEY, Group and Media SUPABASE_SECRET_KEY, and Location SUPABASE_KEY. Confirm post-exposure versions separately for the worker and running replicas. Prefer owner-issued scoped credentials. Never copy a suspect version from an old container. Publishable Auth keys are public-client configuration and must match the issuer. Do not use them as database passwords. LiveKit credentials remain out of scope while disabled.

### Messaging connection handoff

The direct URI points to the authorized shared project on port 5432. PG_SSL and trusted database CA configured. Phase 2.2 supersedes the earlier password rejection. The corrected login attempt timed out before any SQL. A separate TLS-only probe succeeded. Do not retry with the exposed password.

The loader falls back to DATABASE_URL, requests search_path=messaging_service via a startup option and enables certificate verification with PG_SSL=true. Confirm session-pooler acceptance of that option before relying on it. Avoid URI sslmode, sslrootcert, sslkey and sslcert options that replace the pg SSL object. If needed, obtain the database CA from Database Settings → SSL Configuration and configure trust in the Node runtime. The internal gRPC CA serves a different purpose. See [Supabase connections](https://supabase.com/docs/guides/database/connecting-to-postgres) and [node-postgres SSL](https://node-postgres.com/features/ssl).

Use an authorized login with database CONNECT, schema USAGE, SELECT/INSERT/UPDATE on the five runtime tables and EXECUTE on send_message_tx. No application DELETE or DDL requirement was identified in the reviewed runtime paths. Migration 001 grants broader DML to service_role conditionally. It enables RLS on every table. Migration 002 grants function execution conditionally to messaging_app but its SECURITY INVOKER function still needs effective table access. A role name alone proves nothing. Check policies as the actual application role. Keep ledger inspection separate if the runtime role lacks access.

### Directional credential inventory

Ten pairs passed local validation in Phase 2.1. Matching values do not establish secrecy. The two Messaging directions below are now blocked pending replacement.

| Caller → receiver | Variable | Local evidence |
|---|---|---|
| Auth → Group | AUTH_TO_GROUP_GRPC_KEY | Fresh local pair verified |
| Group → Auth | GROUP_TO_AUTH_GRPC_KEY | Fresh local pair verified |
| Group → Media | GROUP_TO_MEDIA_GRPC_KEY | Fresh local pair verified |
| Media → Auth | MEDIA_TO_AUTH_GRPC_KEY | Fresh local pair verified |
| Messaging → Auth | MESSAGING_TO_AUTH_GRPC_KEY | Exposed in screenshot. Replace both ends together after approval. |
| Messaging → Group | MESSAGING_TO_GROUP_GRPC_KEY | Exposed in screenshot. Replace both ends together after approval. |
| Auth → Location | AUTH_SERVICE_SECRET | Fresh local pair verified |
| Media → Group | MEDIA_SERVICE_GRPC_KEY | Fresh local pair verified |
| Location → Group | LOCATION_SERVICE_GRPC_KEY | Fresh local pair verified |
| Group → Location | GROUP_TO_LOCATION_GRPC_KEY | Fresh local pair verified including worker inheritance |

Confirm privileged Supabase exposure remediation with owners before deployment. No shared credentials changed.

Use default Compose discovery from Team or explicitly include docker-compose.override.yml after docker-compose.yml. The override uses Windows LOCALAPPDATA integration TLS directories for Auth and Media instead of the mismatched repository CA files. Group and Location retain existing mounts. The retired alias is absent. LiveKit stays disabled. Port availability must be rechecked during cutover.

### Read-only database checks prepared but not executed

Run each block only on its corresponding existing database with a read-only role. Compare missing or changed objects with the reviewed SQL. Catalog matches indicate structure, not historical execution. For Auth and Group obtain the owner's deployment record or migration ledger separately. Do not run migration runners.

Auth 001 and 002

```sql
BEGIN READ ONLY;
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema='public' AND table_name='profiles'
  AND column_name IN ('status','suspended_at');
SELECT conname, convalidated FROM pg_constraint
WHERE conrelid=to_regclass('public.profiles') AND conname='profiles_status_check';
SELECT proname, pg_get_function_identity_arguments(oid) FROM pg_proc
WHERE pronamespace=to_regnamespace('public') AND proname IN
 ('acquire_profiles_admin_lock','assert_admin_action_allowed',
  'suspend_profile_guarded','prevent_last_active_admin_loss');
SELECT tgname,tgenabled FROM pg_trigger WHERE tgrelid=to_regclass('public.profiles')
 AND tgname IN ('trg_01_acquire_profiles_admin_lock','trg_02_prevent_last_active_admin_loss');
ROLLBACK;
```

Group 014, 015 and 016

```sql
BEGIN READ ONLY;
SELECT to_regclass('group_service.location_cleanup_outbox') AS outbox,
 to_regprocedure('group_service.finish_location_cleanup(uuid,uuid,boolean)') AS finish,
 to_regprocedure('group_service.review_location_cleanup(uuid,uuid,text)') AS review,
 to_regclass('group_service.call_sessions') AS sessions,
 to_regclass('group_service.call_participants') AS participants,
 to_regclass('group_service.one_open_call') AS open_index,
 to_regprocedure('group_service.call_allowed(uuid,uuid,text,uuid)') AS policy;
SELECT oid::regprocedure, position('review' in lower(prosrc))>0 AS contains_review
FROM pg_proc WHERE oid=to_regprocedure('group_service.claim_location_cleanup()');
SELECT tgrelid::regclass,tgname,tgenabled FROM pg_trigger
WHERE tgrelid IN (to_regclass('group_service.groups'),to_regclass('group_service.group_members'),
 to_regclass('group_service.call_sessions'),to_regclass('group_service.call_participants'))
 AND tgname IN ('queue_location_group','queue_location_member','guard_call_state','guard_call_admission');
ROLLBACK;
```

Messaging 001 and 002

```sql
BEGIN READ ONLY;
SELECT name,to_regclass('messaging_service.'||name) AS relation
FROM unnest(ARRAY['schema_migrations','conversations','conversation_participants',
 'messages','message_receipts','user_conversation_state']) AS t(name);
SELECT to_regprocedure('messaging_service.send_message_tx(uuid,uuid,uuid,character varying,text,uuid,jsonb,jsonb,uuid)');
ROLLBACK;
```

Only if the Messaging ledger exists and the role can read it

```sql
BEGIN READ ONLY;
SELECT version,applied_at FROM messaging_service.schema_migrations
WHERE version IN ('001_create_messaging_tables','002_messaging_transactions')
ORDER BY version;
ROLLBACK;
```

Messaging runtime role, after confirming the schema and objects exist. Run using the intended application identity. Active RLS requires policy review for each operation. Privileges alone do not prove row visibility.

```sql
BEGIN READ ONLY;
SELECT has_database_privilege(current_database(),'CONNECT') AS db_connect,
       has_schema_privilege('messaging_service','USAGE') AS schema_usage,
       'messaging_service' = ANY(current_schemas(false)) AS schema_on_path,
       has_function_privilege(
         to_regprocedure('messaging_service.send_message_tx(uuid,uuid,uuid,character varying,text,uuid,jsonb,jsonb,uuid)'),
         'EXECUTE') AS send_allowed;
SELECT c.relname, has_table_privilege(c.oid,'SELECT') AS can_read,
       has_table_privilege(c.oid,'INSERT') AS can_insert,
       has_table_privilege(c.oid,'UPDATE') AS can_update,
       row_security_active(c.oid) AS rls_active,
       (SELECT count(*) FROM pg_policy p WHERE p.polrelid=c.oid) AS policy_count
FROM pg_class c WHERE c.relnamespace=to_regnamespace('messaging_service')
AND c.relname IN ('conversations','conversation_participants','messages',
                  'message_receipts','user_conversation_state')
ORDER BY c.relname;
ROLLBACK;
```

## Phase 3 preflight, 2026-12-29

Historical preflight. The execution record below supersedes pending statuses and migration instructions.

### Database gate

Read-only catalog preflight found no messaging_service schema or messaging_app role. The postgres login can create schemas. Client TLS verification to the Session pooler succeeded. pg_stat_ssl for the current backend returned false. Confirm the pooler-to-database transport with the provider before claiming end-to-end encryption.

After explicit Messaging approval, recheck schema absence, approved file list and verified TLS. Run node src/config/migrate.js up from services/messaging-service with NODE_EXTRA_CA_CERTS pointing at the existing local pooler CA. Keep raw failures private. The runtime image excludes the runner. The revised runner serializes up runs and commits the two standalone SQL bodies and both ledger entries together. A failed commit acknowledgement requires catalog inspection before retry. Never run down against shared data. It drops the function, tables, ledger and schema. Use forward fixes after commit.

Check schema_migrations for exactly 001_create_messaging_tables and 002_messaging_transactions. Verify five primary keys, valid foreign keys and checks, unique direct pair, group, participant, receipt and state keys, unique conversation sequence and conversation/sender/client_msg_id, six explicit indexes and valid backing indexes. Check pg_proc signature, invoker security, empty search path and EXECUTE ACL. Confirm RLS on all five, no anonymous or authenticated access and no service_role ledger rights. Review service_role CRUD including DELETE separately. Verify a second up skips both. Only approved fixtures can prove concurrent retry behavior, active participant enforcement and unread counts. Local mock runner, repository validation and mock TLS passed 7/7. No shared DDL or fixture writes.

Runtime postgres is overprivileged and can bypass ordinary owner RLS. Use a separate login with CONNECT, schema USAGE, SELECT/INSERT/UPDATE on conversations, conversation_participants, messages, message_receipts and user_conversation_state, plus EXECUTE on the nine-argument send_message_tx. No DELETE, ledger, DDL, ownership or BYPASSRLS needed. Add reviewed role-specific RLS policies before switching. The invoker function needs underlying table access and 001 enables RLS without policies.

Keep Group 015 separate. Its claim replacement can move unsupported jobs to review. Verify the deployed worker handles review, lease tokens, retries and in-flight claims on disposable data before separate approval. Keep 016 deferred and LiveKit off. Recheck membership dependencies, absent call objects, one-open-call index, state and admission triggers, service grants, revoked public access and membership revocation before call tests.

### Docker rollback inventory

Project circleup-team on circleup-network. The four API containers came from CircleUp-Group-gRPC. The worker came from CircleUp-Team. These are observed immutable IDs, with no backup tags created yet.

| Service | Container prefix | Image SHA-256 | Existing host ports |
|---|---|---|---|
| Auth | 88bee79ff5dd | 4b3c0fddffe01df4b89184ff9673d44d47356dc9f2b28106dcbbdb1c8dc63455 | wildcard 5001 |
| Group | 401bef88b343 | 8047dd833338ecdc5dd5f5638538667c6f7cd65548f0d993ad5c34788123ca6a | wildcard 3002, loopback 50052 |
| Location | 7019271e2317 | 7127e63a6873b73bafe196438a770b42964cb248a43923d483c59f3a0cccd629 | wildcard 5000 |
| Media | None | Upload, list, signed retrieval and byte comparison passed. Group usage unavailable. |
| Cleanup worker | Done | Phase 6.1 recreated worker (`0c1605c8a9ed`, `circleup-group-service:phase61-gen`, `restarts=0`) with matching `GROUP_TO_LOCATION_GRPC_KEY` and no deprecated `AUTH_SERVICE_GRPC_KEY`. Non-mutating TLS/auth probe against `location-service:50053` returned `INVALID_ARGUMENT (3)` (good key) / `UNAUTHENTICATED (16)` (bad key). Outbox `3` `done`, `0` open. |

Compose quiet validation passed. After approval recheck IDs, tag each by ID under unique rollback tags and retain the original Group tag unchanged. Use the common files plus a final stdin Compose override assigning Group a unique candidate image for both build and up. Verify resolved ports, network and worker ID before and after. Build all five first. Use scoped up -d --no-deps --no-build for the five named APIs only. Exclude cleanup compose, orphan removal and the separate circleup project. On failure retain the worker and restrict any rollback to affected APIs using saved image IDs with current safe bindings and credentials. Old Auth and Group images are not known healthy.

### Authenticated acceptance after fixture approval

Use two isolated browser sessions and disposable A and B. Confirm member-app HTTP and messagingWs defaults against local ports and allowed origins. Register and log in through /api/auth, verify /me, create /api/groups as A and check ownership. Deny B access to members, group conversation and media before joining. Invite via /api/groups/:groupId/invitations and accept via /api/invitations/:invitationId/accept. Verify B membership and denied owner operations.

Under /api/messaging create conversations/direct and conversations/group/:groupId. Reject missing and invalid socket tokens. Verify presence, conversation:join, typing:start/stop and typing:update. Send via message:send and retry the same client ID concurrently. Require one stored sequence and no duplicate unread increment. Verify message:ack, message:new, delivered then read watermarks. Disconnect B, send, reconnect, conversation:sync and compare paginated history without gaps or duplicates. Use synthetic coordinates for /location/start, /update, /live/:groupId and /stop under the location prefix. Upload a harmless fixture via /api/media/upload, list by group and retrieve /api/media/download/:mediaId. Compare bytes privately. Never log tokens or signed links.

## Approved Phase 3 execution, 2026-12-29

Messaging 001 and 002 committed together. Both ledger rows had timestamps and replay applied zero files. Verified five application PKs, six FKs, seven unique constraints, 15 checks, 18 valid application indexes and a separate ledger PK. The message idempotency index exists. The nine-argument send_message_tx runs as invoker with empty search path and a row lock. All five application tables have RLS and zero policies. Only owner and service_role have explicit application access. The latter has schema usage, CRUD and function execution. Ledger ACL is owner-only. No shared fixtures or down migrations. Group 015 and 016 remain deferred.

| Service | Container | Image | Health route |
|---|---|---|---|
| Auth | fb6ef45a09a6 | 2cd14c38f380 | 5001/api/auth/test |
| Group | 601bbb1b9607 | 5a65aaccff86 | 3002/health |
| Location | 8c02a5762d52 | a0e9ed86268f | 5000/health |
| Media | None | Upload, list, signed retrieval and byte comparison passed. Group usage unavailable. |
| Messaging | dddfb41446a1 | fe306410dfc2 | 5005/health |

All five returned 200, healthy, zero restarts, localhost HTTP only. Each protected REST probe rejected absent and malformed tokens with 401, including the previously exposed Media listing. Messaging confirmed verified TLS and two ledger rows inside Docker. Engine.IO opened and Socket.IO rejected missing and invalid tokens over WebSocket.

Use the existing Compose files with a final stdin override setting services.group-service.image to circleup-group-service:phase3-15e8a75. Plain Compose could replace the candidate Group image. Preserve circleup-group-service:1.0.0. Under circleup-rollback/ the Group, Media and Location repositories use the service name and original 12-character image ID as tag. Docker lacked the original Auth and worker image objects. Separate filtered filesystem imports auth-user-service:4b3c0fddffe0-filesystem (b2ef981021af) and location-cleanup-worker:92a548632f50-filesystem (ed6419cb33b3) omit runtime environment and mounts. They are untested recovery copies with different image IDs. Worker 1fb20b6a72fd remains on 92a548632f50 with zero restarts.

Security issues remain open. Messaging runs as postgres, and the pooler backend reported no PostgreSQL TLS. The worker and Location both have GROUP_TO_LOCATION_GRPC_KEY but values differ. Worker Supabase key comparisons matched Group. Leave worker unchanged until separately approved. No lifecycle or cleanup calls. See PROJECT_STATUS.md for the live RPC matrix.

## Phase 4 preflight, 2026-12-29

Run 3eee1c1c-e0f7-4edf-87c4-c1ae80ff2a4b is reserved, awaiting service and database owner approval. No fixture rows or files created. No object IDs assigned. Never adopt a matching pre-existing record.

Member app at http://localhost:5173 uses the Vite defaults below. Chrome verified the effective URLs, separate storage in two disposable contexts, /app redirect to login, registration rendering, session store clearing with inert markers, five cross-origin 401 responses and the Engine.IO opening handshake. No login or authenticated logout yet. Lint passed, 9/9 client tests passed and production build passed with a chunk size warning.

| Vite variable | Localhost port and base path |
|---|---|
| VITE_AUTH_API_URL | 5001/api/auth |
| VITE_GROUP_API_URL | 3002 |
| VITE_LOCATION_API_URL | 5000 |
| VITE_MEDIA_API_URL | 5004/api/media |
| VITE_MESSAGING_API_URL | 5005/api/messaging |
| VITE_MESSAGING_WS_URL | 5005 |

### Fixture ledger and limits

Read-only preflight returned zero exact matches for cu-a-<run>@example.invalid and cu-b-<run>@example.invalid, group CU-<run>, and five client UUIDs formed by replacing the last digit of the run ID with 1 through 5. Repeat these checks immediately before provisioning. If registration uses other controlled inboxes, first check those exact addresses. Supabase signUp may send confirmation messages. Use only approved controlled inboxes or approved no-email admin provisioning. Use a private LINK invitation, never log or distribute the token.

| Fixture | Authorized scope after confirmation | Expected application rows | Created IDs |
|---|---|---|---|
| A and B | Provision, login, read profile, logout locally | 2 users and 2 profiles, session records may vary | None |
| A-owned group | Create, verify A ownership, check B denied, invite B, B joins | 1 group, 2 membership rows, 1 invitation | None |
| Conversations | A and B only, one direct and one for this group | 2 conversations, 4 participants, 4 user states | None |
| Text | Direct A/B, group A/B and one group catch-up after disconnect | 5 messages, zero extra on retry, up to 10 distinct message/user receipt pairs | None |
| Pin and live share | A creates pin, B reads. A starts, updates once and stops synthetic location | 1 pin, 1 live row then 0 after explicit approval of stop semantics | None |
| Media | None | Upload, list, signed retrieval and byte comparison passed. Group usage unavailable. |

Record exact response IDs before dependent operations. Match Auth response ID to /me and synthetic address, then creator, owner membership, names and run marker. Verify both conversation participant sets and group binding. Query only recorded IDs. Stop on any conflict, unexpected owner, extra participant, uncertain write outcome or nonzero preexisting fixture count. Bind receipt checks to the five stored message IDs. Require monotonic sequence, no unread inflation on retry and equal history on both clients. Verify new group prefix is empty before upload. The circle-up bucket uses <groupId>/<randomUUID> and <groupId>/thumbnails/<randomUUID>.webp with upsert disabled. Compare downloaded bytes privately. No second group or third user is approved, so leave cross-group and outsider-only cases open where needed.

Live start upserts on (user_id,group_id). Verify absence before starting. Stop deletes the one active row matching owner and group. Require explicit confirmation of that side effect before starting. Never delete accounts, memberships, groups, pins or media. Do not trigger Auth lifecycle actions or worker operations.

### Acceptance and security

No new Excel IDs qualify. CU-03, CU-04, CU-06, CU-07 and CU-08 remain Done. CU-05, CU-09, CU-14, CU-15 and CU-16 remain None. The original workbook was not found in this workspace. Do not infer additional definitions.

The cleanup worker key mismatch, privileged Messaging postgres login, missing role-specific RLS policies, uncertain backend TLS, untested Auth and worker filesystem rollback copies, membership-generation protection for delayed cleanup after rejoin, and deferred Group 015/016 remain open. Keep LiveKit disabled. See PROJECT_STATUS.md for the local RPC correction.

## Phase 4 approved run 3eee1c1c-e0f7-4edf-87c4-c1ae80ff2a4b

This execution record supersedes the preflight inventory. The owners approved two email-free accounts, one group and link, two conversations, five messages, one pin, one controlled live session, one image and its thumbnail. All exact sentinels were empty. Both /me IDs matched the provisioned accounts. A created the named group and was its sole OWNER before B joined as MEMBER. No token, password or signed link belongs in this ledger.

| Fixture | Recorded IDs |
|---|---|
| A and B respectively | e751676b-c71e-465c-8ade-08f80cb1d761, f4d93f63-cd16-4a72-85f2-9cd67750ad91 |
| Group | b2bca04b-142d-4e59-a807-1a51cd5ba88b |
| LINK invitation | 7d25db8f-0429-466e-8783-e9c48ed9fce9 |
| Membership set | b3092c8b-7b86-43ed-9fed-5d96cce75f2a, 82224123-273e-42a4-b69c-572be083a5bd |
| Direct | 8718ac32-9159-4875-bcb0-56d17ab464e3 |
| Group conversation | 19de4633-8526-4903-b707-75957b596d66 |
| Participants | 4721aa15-9290-4393-9fbc-628bc396dd23, 637f0bdf-9f6e-4160-b0de-ff29409cd674, f3e32644-3323-4fa6-818e-969c4d424ca2, 863abce8-9e28-4687-bf16-66acb00f890f |
| User state | 71de9868-597f-4859-9c22-97ef6b9fbb32, 7359e9bc-f384-4184-a5f0-ac74d6a8de2e, cbf93673-3f0b-48c4-8a3b-f387909e0cca, e9daebc9-0532-4c72-92dd-47ea551dbced |
| Direct messages in order | fb84e20b-9e8b-4307-982a-aea99f3a9286, ad022b84-3bc3-4107-a1a6-ba3c302e4952 |
| Group messages in order | 864da375-f836-4dce-bdc2-5ec80698c129, f8f6a669-60d5-4b4c-a49d-8422a6fdc9ae, 30b2449b-e142-4d5d-9b83-e979e156eb4c |
| Pin | 312850fb-0a6f-4d03-99f5-f8f10bc19b73 |
| Live share | A plus group composite key. Stopped normally, zero rows remaining. Surrogate ID was not retained. |
| Media | None | Upload, list, signed retrieval and byte comparison passed. Group usage unavailable. |
| Storage objects | 92155b82-d9b8-4f30-90a2-4e42e0c69fb1, 2afde06a-d2c4-47ee-8f02-aa64c62801d2 |

CU-14 now meets the documented Auth login and PostgreSQL integration checks. The original Excel workbook remains unavailable. CU-09 awaits lifecycle acceptance. See PROJECT_STATUS.md for limitations.

Final receipt IDs for direct chat were acbb323d-63c5-48e1-b9d7-11c40cc5dea4 and 2318a7cd-428c-47ef-931d-535bf26a2938. Group receipt IDs were dd343376-97ed-4eca-9848-fd726d406a93, b37ec02b-ff32-4ca4-8950-5cf79c79c989 and e397bc1b-db6a-4b20-b319-cf4232dbb5e7. All five had delivery and read timestamps. B unread returned to zero.

## Phase 9.2.2 Gate D — approved disposable account deletion (Option 1), 2026-12-29

- **Temporary fixture join & live-location setup**: Owner A invited `cu-p922-disp-1c4f5898@example.invalid` (`9db3ae99-0311-4411-892f-5f6185d1d0b5`) into `b2bca04b-142d-4e59-a807-1a51cd5ba88b` (`EMAIL` invite `a195722b-0ef5-43a3-9d0f-ed3d8311c371`, `201` → `200`, `membership_id=b575c408-150f-41af-94bf-c6d8810006aa`, `role=MEMBER`). Started 1 synthetic live-location session (`POST /location/start` `200`, `0.0101, -0.0202`, `duration=15`; verified `is_active=true`, `membership_id` matched).
- **Deletion & Auth→Location cleanup (`PASS`)**: `DELETE /api/auth/account/9db3ae99-0311-4411-892f-5f6185d1d0b5` returned `200` (`deleted=true`, `profileDeleted=true`, **`locationCleanup: { success: true, stopped_count: 1 }`**). Verified `dispLiveRowsTotal=0`, `dispActiveLiveRowsAfter=0`; legacy/other location rows unchanged (`total_other=4, active_other=4, null_gen_other=4`, `pins=2/2 null`).
- **Lifecycle delivery (`0e6717e2-af56-4f07-8875-d9ba2cb67931`, `v3 DELETED`, `created_at=15:54:12.276Z`)**: Group received `+2.27s` / completed `+4.36s` / `DELIVERED` `+4.04s` (`attempts=1`); Messaging received `+4.78s` / completed `+5.71s` / `DELIVERED` `+6.06s` (`attempts=1`); parent outbox `DELIVERED` `+6.06s` (`0` non-delivered). Client wall-clock: Socket.IO disconnect `9.04s` (`io server disconnect`), `group=messaging=outbox=13.31s`. `authState`, `grpState`, and `msgState` all `version=3, last_status=DELETED` (`grpEvents=3`, `msgEvents=3`, zero duplicates).
- **Post-deletion rejections**: Auth admin lookup `404`, Auth `/me` `401`, Messaging `/conversations` `401`, Messaging send `401`, Socket.IO reconnect rejected (`"Invalid or expired access token"`).
- **Temporary membership cleanup (`PASS`, approved follow-up)**: Owner A executed `DELETE /api/groups/b2bca04b-142d-4e59-a807-1a51cd5ba88b/members/9db3ae99-0311-4411-892f-5f6185d1d0b5` → **`200`** (`"Group member removed successfully"`). Trigger `queue_location_member` enqueued job **`9099567c-0dc9-49f9-bd94-d0b9df69b953`** (`operation=StopMemberLocation`, `group_id=b2bca04b-...`, `user_id=9db3ae99-...`, `membership_id=b575c408-150f-41af-94bf-c6d8810006aa`), processed by unchanged `location-cleanup-worker` to **`outcome=done`** (`attempts=1`, `last_error=null`, `created_at=15:57:20.594Z`, `finished_at=15:57:24.564Z`, `+3.97s` DB / `10.81s` wall-clock). Prior `3` jobs (`20b334f1-...`, `b7502495-...`, `532743f5-...`) untouched (`done: 3 -> 4`, `open: 0`); `dispLiveAfter=0`; `b2bca04b-...` restored to **`2` members** (`OWNER` + `MEMBER`). Accepted historical invite `a195722b-0ef5-43a3-9d0f-ed3d8311c371` retained for audit (`ACCEPTED: 2`, `REVOKED: 1`). Group/rules/media/pins/otherLive/convs/msgs/profiles/active_admins all unchanged. See [AUTH_LIFECYCLE_NOTIFICATIONS.md](AUTH_LIFECYCLE_NOTIFICATIONS.md) for the future automated deleted-user membership cleanup design (not implemented).
- **Unrelated data & runtime**: `profiles=19`, `active_admins=1`, `disp_profile_count=0`, `otherOutbox=0`, `nonDeliveredDeliveries=0`, `convs=3`, `msgs=7`, `participants=5`, `media=11`, Owner A/Member B/Admin `active`. **10/10** containers `running` (`9/9` healthy, `restarts=0`), all HTTP checks + `/ready` `200`, both Redis `NOAUTH`, `0` secret hits in logs/repo, `git diff --check` exit `0`.
- **Tracker updated**: **`CU-09` → `Done`** (synchronous Auth→Location gRPC verified live with `stopped_count=1`; durable Location outbox remains disabled). `CU-16` remains **`None`**.

## Phase 9.2.2 live lifecycle acceptance and LiveKit Redis security (Gates A, B, C, E), 2026-12-29

- **Gate A — Live Group conversation RLS sync (`PASS`)**: Synthetic Member B (`f4d93f63-...`) `POST /api/messaging/conversations/group/b2bca04b-142d-4e59-a807-1a51cd5ba88b` returned `HTTP 200` (`"Group conversation synced"`), reused `19de4633-8526-4903-b707-75957b596d66`, zero `42501`, all before/after aggregate counts (`convs=3`, `target_participants=2`, `total_messages=7`, `target_messages=3`, `ucs_count=5`, `auth_outbox=0`), participant rows, and `rowsecurity=true` preserved.
- **Gate E — Messaging migration ledger reconciliation (`PASS`)**: Verified exact schema equivalence of deployed `003` (role `messaging_app` `NOBYPASSRLS`, `7` functions, `13` RLS policies, table/schema grants, `schema_migrations` revoked) and `004` (`account_lifecycle_events`/`state`, `8` constraints, `3` indexes, `2` RLS policies, `record_account_lifecycle_event`). Atomically inserted `003_proposed_least_privilege_rls` and `004_proposed_account_lifecycle` (`ON CONFLICT (version) DO NOTHING`); total rows `2 -> 4`, existing `001`/`002` timestamps (`2026-12-29T09:27:42.870Z`) unchanged, `messaging_app` still revoked.
- **Gate B — LiveKit Redis `requirepass` hardening (`PASS`)**: Confirmed `0` active rooms, backed up AOF to scratch, generated fresh 64-hex CSPRNG `LIVEKIT_REDIS_PASSWORD` in gitignored `.env.livekit-redis` (distinct from Messaging Redis). Pinned `compose.livekit.yaml` `livekit-redis` to `redis@sha256:7f7d30b7...` with `--requirepass`, `--protected-mode yes`, authenticated healthcheck, and native LiveKit `v1.14.1` `LIVEKIT_REDIS_PASSWORD` env var. Recreated only `livekit-redis` (`44cd5b06ce7b`) and `livekit` (`95528844e809`, preserving `circleup-livekit-redis-data`, `17880`/`17881/tcp`/`17882/udp`, and read-only YAML mount). Verified unauthenticated `NOAUTH`, `DBSIZE=2`, `noeviction`, `aof_enabled:1` / `aof_current_size:831221` / `ok`, WSS proxy `200`, `WSS_VALIDATE=200:success`, revocation across Redis+LiveKit restart (`pre=200`, `postRevoked=401`, `postAbsent=401`, `afterRestartRevoked=401`, `afterRestartAbsent=401`, `afterRestartRejoin=200`, `endRooms=0`). Messaging Redis (`817669243f2e`) and `livekit-wss` (`f83a9681ec67`) unchanged.
- **Gate C — Disposable non-admin lifecycle acceptance (`PASS`; Gate D NOT approved)**: Created single disposable non-admin user `9db3ae99-0311-4411-892f-5f6185d1d0b5` (`cu-p922-disp-1c4f5898@example.invalid`, `role=user`, `owned_groups=0`; **retained active for future Gate D**).
  - **Suspend (`d0a6073b-...`, `v1`)**: `PATCH /api/auth/account/:id/suspend` `200`, Auth→Location `stopUserLocationSharing` returned `success=true, stopped_count=0`, active Socket.IO disconnected (`io server disconnect`, `12.0s` client wall-clock). From `outbox.created_at`: Group received `+1.84s` / completed `+4.70s` / `DELIVERED` `+5.17s`; Messaging received `+6.91s` / completed `+8.34s` / `DELIVERED` `+8.80s`; parent `DELIVERED` `+8.80s`. Post-suspend: Auth `/me` `403`, login `403`, Messaging convs `401`, send `401`, Socket.IO rejected.
  - **Restore (`adf273ed-...`, `v2`)**: Admin `PATCH /api/auth/account/:id/reactivate` `200` (admin profile untouched). From `outbox.created_at`: Group received `+1.41s` / completed `+2.37s` / `DELIVERED` `+2.31s`; Messaging received `+3.18s` / completed `+4.41s` / `DELIVERED` `+4.78s`; parent `DELIVERED` `+4.78s`. Post-restore: login `200`, Auth `/me` `200`, Messaging convs `200`, Socket.IO reconnect `true`.
  - **Duplicate/stale replay (`v1` `event_id` while at `v2`)**: Both `Group` & `Messaging` returned `{ accepted: true, duplicate: true, stale: false }` (early duplicate-`event_id` return path in `lifecycle.js:122` / `accountRevocation.js:313`); DB state stayed `ACTIVE` at `v2` (`updated_at` unchanged), Auth/Messaging stayed `200`. Note: distinct-`event_id` stale rejection (`v1 < v2`) was verified in disposable PG18 E2E, not executed on shared DB to avoid extra ledger rows.
  - **Isolation & hygiene**: `profiles=20` (`active_admins=1`, `non_active_others=0`, `other_outbox=0`), `outbox_total=2` (`0` non-delivered), `del_total=4` (`0` non-delivered), `grp_events=2` (`0` incomplete), `msg_events=2` (`0` incomplete), `msg_ledger_rows=4`, `convs=3`, `msgs=7`. **10/10** containers `running`, `restarts=0`, all 5 HTTP checks + `/ready` (`database: UP, redis: UP`) + Vite `200`, both Redis `NOAUTH`, compose `config --quiet` `0/0/0`, log secret scan `0/0/0/0`, repo secret scan `0` hits, `git diff --check` `0`.
- **Tracker retained**: `CU-03/04/05/06/07/08/14/15` **Done**; `CU-09` and `CU-16` **None**.

## Phase 9.2.1 approved account lifecycle cutover (COMPLETED), 2026-12-29

- **Signed TLS certificate verified**: `messaging.crt` signed by existing CircleUp Development Root CA (`EA:6E:76:...`). Confirmed `CERT_MATCHES_KEY=True`, `CERT_MATCHES_CSR=True`, `openssl verify -purpose sslserver -verify_hostname messaging-service`: `OK`, `SAN=DNS:messaging-service`, `EKU=TLS Web Server Authentication`, valid `Dec 29 2026`–`Dec 29 2027`, zero keys/certs tracked in Git, mounted read-only at `/app/msg-certs:ro`.
- **Messaging receiver deployed (`6500ff9d569b`, `circleup-messaging-service:phase921-lifecycle`, `2e63934ab966`)**: Rollback tagged `circleup-rollback/messaging-service:phase91-redis-6377d67ddbd3`. `MESSAGING_LIFECYCLE_GRPC_ENABLED=true`, internal `50055` (NOT host-published; `PortBindings` only `127.0.0.1:5005`), `/health` `200`, `/ready` `200` (`database: UP`, `redis: UP`), `NOAUTH` enforced on Messaging Redis. Live gRPC probes (zero DB writes): hostname mismatch `14`, valid key + bad payload `3 ("Invalid event_id")`, wrong key `16`, forbidden caller `media-service` `7`, duplicate metadata `16`.
- **Auth dispatcher deployed (`1f13655281a3`, `circleup-auth-service:phase921-lifecycle`, `18a428180b6b`)**: Rollback tagged `circleup-rollback/auth-user-service:phase71-lifecycle-14496060e65a`. `AUTH_LIFECYCLE_OUTBOX_ENABLED=true`, `AUTH_LIFECYCLE_GROUP_ENABLED=true`, `AUTH_LIFECYCLE_MESSAGING_ENABLED=true`, `AUTH_LIFECYCLE_LOCATION_ENABLED=false` (targets `messaging-service:50055` and `group-service:50052`). Verified live from inside Auth container: `Auth -> Messaging` `3`/`16`, `Auth -> Group` `CheckGroupExists OK` & `NotifyAccountLifecycle` `3`/`16`, `Messaging -> Auth CheckUserStatus` `{exists:true, active:true}`, `buildDefaultDestinations=['group','messaging']`, `claimForDestination('group'/'messaging')` both `0` rows, `AUTH_ME_UNAUTH=401`.
- **Invariants & DB**: **10/10** containers running/healthy (`restarts=0`), all **8** unrelated containers retained exact original IDs, zero gRPC/Redis host ports, DB unchanged (`profiles=19, active_admins=1, auth_outbox=0, auth_deliveries=0, grp_events=0, msg_events=0, convs=3, msgs=7`), secret scan `102` paths `0` hits, `git diff --check` exit `0`. Live synthetic lifecycle acceptance testing and Member B `POST /conversations/group/b2bca04b-...` remain pending separate approval.
- **Tracker retained**: `CU-03/04/05/06/07/08/14/15` **Done**; `CU-09` and `CU-16` **None**.

## Phase 9.2.1 approved account lifecycle cutover (partial — stopped at encrypted CA passphrase), 2026-12-29

- **Stale-lease fencing added before applying Auth `003`**: Added `lease_token uuid` to `account_lifecycle_deliveries` / `account_lifecycle_outbox` and fencing checks inside `mark_account_lifecycle_delivery_succeeded` & `mark_account_lifecycle_delivery_failed` (updated `lifecycleOutbox.js` to pass `row.lease_token`). Verified Auth lifecycle tests **`5/5` pass** and disposable PG18 `002 + 003` rehearsal **`AUTH_002_003_LEASE_FENCING_OK`** (last-admin block enqueued `0` rows, stale `tok1` returned `false` on succeed & fail, fresh `tok2` succeeded, clean rollback).
- **Shared DB migrations APPLIED (backed up `scratch/phase921_db_backup_before.json`; dispatchers still disabled)**:
  - **Messaging `004_proposed_account_lifecycle.sql`**: **Applied & verified** (`account_lifecycle_events` & `account_lifecycle_state`, `rowsecurity=true`, `hasRpc=true`, `messaging_app` `sel/ins/upd/exec_rpc=true`, `del=false`, `bypass_rls=false`, `anonExec=false`, `convs=3`, `msgs=7` intact). Note: `schema_migrations` ledger remains `['001_create_messaging_tables', '002_messaging_transactions']` (matching Phase 7's convention for `003`).
  - **Auth `003_proposed_account_lifecycle_outbox.sql`**: **Applied & verified** (`4` tables `rowsecurity=true`, `destinations`: `group=true, messaging=true, location=false`, `trg_01`/`trg_02`/`trg_99_*` `'O'`, ACLs airtight `anon/auth=false`, `sr_claim/sr_succ/sr_fail=true`, `sr_enq/sr_del=false`, `profiles=19`, `active_admins=1`, `outbox=0`, `deliveries=0`).
- **Directional key & CSR prepared**: Generated fresh CSPRNG 64-hex `AUTH_TO_MESSAGING_GRPC_KEY` privately in `services/auth-user-service/.env` and `services/messaging-service/.env` (`len=64`, `authMatchesMessaging=true`, **`11/11` unique**, zero unrelated rotations). Created `%LOCALAPPDATA%\CircleUp\messaging-integration-tls\` with public `circleup-ca.pem` (`EA:6E:76:49:32:93:74:8E:4B:D7:76:04:D6:96:BA:C5:C3:7B:ED:75:80:7C:2B:8F:82:83:A3:93:17:A0:F9:CF`), RSA-2048 `messaging.key`, `messaging.ext` (`SAN=DNS:messaging-service`, `extendedKeyUsage=serverAuth`), and `messaging.csr` (`csrMatchesKey=true`).
- **GENUINE BLOCKER (Tasks 3–5 paused)**: `%LOCALAPPDATA%\CircleUp\ca\circleup-ca.key` is passphrase-encrypted (`-----BEGIN ENCRYPTED PRIVATE KEY-----`, `3446` bytes). Per policy, no passphrase guessing and no competing Root CA created. Running `10/10` containers untouched (`restarts=0`) pending CA owner signing `messaging.crt`. Task 6 (live Member B `POST /conversations/group/b2bca04b-...`) kept pending explicit fixture-write approval.
- **Tracker retained**: `CU-03/04/05/06/07/08/14/15` **Done**; `CU-09` and `CU-16` **None**.

## Phase 9.2 complete account lifecycle integration, 2026-12-29

- **Auth-to-Messaging gRPC & startup wiring (LOCAL ONLY — default OFF, NOT deployed)**:
  - Implemented [messaging.client.js](../services/auth-user-service/src/grpc/client/messaging.client.js) (`notifyMessagingAccountLifecycle`, `closeMessagingClient` wired into `auth-user-service/src/server.js`), mirroring `group.client.js`: PEM Root CA + hostname verification, override blocked outside `development`/`test`, distinct 64-hex `AUTH_TO_MESSAGING_GRPC_KEY`, bounded deadlines/retries, strict UUID/enum/version/timestamp checks, sanitized logs.
  - Added `createPgMessagingLifecycleStore(db)` (with `verifySchemaReady()`, parameterized queries, zero `DELETE`) in `services/messaging-service/src/services/accountRevocation.js`, fixed `accountRevocation` forwarding in `src/routes/messaging.routes.js`, and wired opt-in `MESSAGING_LIFECYCLE_GRPC_ENABLED=true` (default `false`) in `src/server.js` (validates TLS/keys & `004` schema fail-closed, creates `app` + `socketApi` **before** binding internal gRPC port, starts drain timer, shuts down cleanly).
- **Per-destination durable outbox (Auth `003` updated locally — NOT applied to shared DB)**:
  - Upgraded unapplied `services/auth-user-service/migrations/003_proposed_account_lifecycle_outbox.sql` with `account_lifecycle_destinations` (`group=true, messaging=true, location=false`), `account_lifecycle_deliveries` (independent `PENDING/DELIVERED/FAILED`, `attempts`, `next_retry_at`, `leased_until`, `last_error_code`), and row-locked RPCs (`claim_account_lifecycle_deliveries` using `FOR UPDATE OF d SKIP LOCKED`, `mark_account_lifecycle_delivery_succeeded`, `mark_account_lifecycle_delivery_failed` w/ terminal quarantine flag). Parent `account_lifecycle_outbox` stays `PENDING` if Group succeeds while Messaging fails.
  - Updated `services/auth-user-service/src/services/lifecycleOutbox.js` with `createSupabaseDestinationOutboxStore`, `buildDefaultDestinations` (`AUTH_LIFECYCLE_GROUP_ENABLED=true`, `AUTH_LIFECYCLE_MESSAGING_ENABLED=false`, `AUTH_LIFECYCLE_LOCATION_ENABLED=false`), optional `createLocationLifecycleSender` (skips `ACTIVE` restoration so stopped location never auto-restarts), and JS `Date` → ISO string normalization for `occurred_at`. Async pre-notification blind window remains explicitly documented.
- **Disposable PG18 + Redis 7 + TLS E2E (`PHASE_9_2_FULL_LIFECYCLE_E2E_OK`)**: Rehearsed Auth `003` (apply + rollback + ACLs), Group `017` (apply + ACLs), and Messaging `001–004` (`messaging_app` `can_del=false`, `verifySchemaReady()`), TLS negative checks (`badCa`, `wrong-host`, key reuse), partial failure isolation (Group & Location delivered, Messaging deferred, parent stayed `PENDING`), expired-lease `SKIP LOCKED` concurrency, duplicate replay (`duplicate=true`), `SUSPENDED` (LiveKit/Group/Messaging/Location revoked across 2 replicas), `ACTIVE` restore (reconnect works, stale `SUSPENDED` rejected, Location NOT restarted), `DELETED` (permanent block, unrelated User B untouched), and Redis outage deferral in PG `004`.
- **LiveKit Redis security review (read-only)**: `circleup-livekit-livekit-redis-1` (`7c8485b03adf`) has `Ports={}`, `aof_enabled:1`, `aof_last_write_status:ok`, `aof_current_size:614485`, `DBSIZE=2`, `noeviction`, `192 MiB`, and **`requirepass` empty**. Hardening plan prepared (dedicated `.env.livekit-redis`, preserve `circleup-livekit-redis-data`, zero-active-room window); NOT executed pending approval.
- **Regressions & containers**: Auth + Group lifecycle unit tests **`8/8` pass**; Messaging full 10-file suite (disposable Redis 7 `noeviction` + PG18) **`28/28` pass** (`0` fail, `0` skip); all **10/10** live containers running/healthy (`restarts=0`); `git diff --check` exit `0`.
- **Tracker retained**: `CU-03/04/05/06/07/08/14/15` **Done**; `CU-09` and `CU-16` **None**.

## Phase 9.1 approved Messaging Redis cutover, 2026-12-29

- **Dedicated Messaging Redis live (`817669243f2e`, `circleup-messaging-redis-messaging-redis-1`)**: Provisioned CSPRNG 64-hex `MESSAGING_REDIS_PASSWORD` into gitignored `.env.messaging-redis` (`.gitignore:3:.env.*`, never printed). Deployed [compose.messaging-redis.yaml](../compose.messaging-redis.yaml) (`redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe`, separate from LiveKit Redis `7c8485b03adf`, `maxmemory-policy=noeviction`, `maxmemory=201326592` [`192 MiB`], `PortBindings={}`, unauthenticated `NOAUTH Authentication required.`, healthy, `restarts=0`).
- **Messaging rebuild & cutover (`9d36ab2cf46c`, `circleup-messaging-service:phase91-redis`, `6377d67ddbd3`)**: Tagged rollback `circleup-rollback/messaging-service:phase7-rls-36b1d3ad2122` (`36b1d3ad2122`). Confirmed `server.js` runs strictly on migrations `001–003` (`has004=false`, lifecycle server/revocation not wired). Built non-root `USER=node` image (`0` vulnerabilities, `156` pkgs, zero `.env*`/cert/key files inside). Updated only `messaging-service` in `docker-compose.override.yml` (`env_file` adds `./.env.messaging-redis`, `MESSAGING_REDIS_ENABLED=true`, `MESSAGING_REDIS_URL=redis://messaging-redis:6379/0`, `MESSAGING_REDIS_PREFIX=cu:msg:`). Recreated **only** `messaging-service` (`--no-deps --no-build --force-recreate --wait`, `UP_EXIT=0`). All **8** prior unrelated containers kept exact IDs (`10/10` total running, `restarts=0`).
- **Live read-only verification (zero shared DB writes)**:
  - Health: Auth `200`, Group `200`, Location `200`, Media `200`, Messaging `/health` `200` (`UP`), Messaging `/ready` `200` (`READY`, `database: UP`, `redis: UP`).
  - Authz: unauth REST `401`, invalid JWT REST `401`, WS missing/invalid token rejected (`false`/`false`), missing conv UUID `404` (RLS anti-enumeration).
  - Fixture history (`3eee1c1c-...`): Owner A & Member B both `200` (`2` convs), DM `seqs: [1, 2]`, Group `seqs: [1, 2, 3]`.
  - Socket.IO + Redis: `connA=true`, `connB=true`, `joinA`/`joinB` `ok=true` (`lastSeq=3`, `onlineCount=2`), live Redis `redisPresenceKeyCount=2`, `cu:msg:rl:*` and `cu:msg:presence:*` keys verified. (Initial 4s ack timeout adjusted to 15s due to ~4.3s remote Supabase RTT on `CheckMembership` + PG `SET LOCAL`.)
  - **Live second-member `POST /conversations/group/:id` test NOT executed**: `sync_verified_group_conversation` updates `updated_at` and participant rows (`DO UPDATE`), so held pending explicit fixture-write approval. The fix is verified `28/28` in disposable local PG18+Redis 7 E2E (`task-1391`, zero code edits since).
- **Tracker retained**: `CU-03/04/05/06/07/08/14/15` **Done**; `CU-09` and `CU-16` **None**.

## Phase 9 final cutover, security and demo readiness, 2026-12-29

- **Baseline & safety**: `develop` @ `15e8a75`; all **9/9** CircleUp containers unchanged and healthy/running (`restarts=0`), all rollback tags preserved, `0` secret/key/hardcoded-path hits in workspace scan, `git diff --check` exit `0`. No approvals inferred from prior reports; no shared DB migrations, credential generations/rotations, container recreations, OS trust installs, firewall edits, or APISIX/CI deployments executed.
- **Messaging Redis hardening (Task 2, NOT deployed)**: Fixed eviction security flaw in [compose.messaging-redis.yaml](../compose.messaging-redis.yaml) (`volatile-ttl` → **`noeviction`**) so short-TTL rate-limit buckets cannot be evicted and silently reset under memory pressure. Added `OOM` classification and `withRedisTimeout` in `src/config/redis.js` and wrapped `redisClient.eval` in `src/socket/redisRateLimit.js`. `compose.messaging-redis.yaml` `config --quiet` exit `0`.
- **Real PG18 + Redis 7 E2E & Messaging bugs fixed (Task 3 & Task 5)**:
  - Built `services/messaging-service/tests/real-distributed-e2e.test.mjs` combining real PG18 (`messaging_app` `NOBYPASSRLS`, migrations `001..004`, RLS active) + real Redis 7 (`noeviction`) + 2 Messaging instances (`createMessagingService`).
  - **Three real bugs caught & fixed**: (1) `auth.middleware.js` omitted `accountRevocation` when delegating to `verifyUserTokenAndStatus`; (2) `accountRevocation.js` retained stale replica-local `localRevoked` entries after another replica processed a strictly newer `ACTIVE` event; (3) **live production bug** — `messaging.service.js`/`conversation.repository.js` executed direct `INSERT ... ON CONFLICT DO UPDATE` on `conversations`, failing with PostgreSQL `42501` under `messaging_app` RLS when a second group member called `POST /api/messaging/conversations/group/:groupId` (fixed by calling migration `003`'s `SECURITY DEFINER` `sync_verified_group_conversation`, falling back strictly on `42883` for `001+002`-only test DBs).
  - Full 10-file Messaging suite (disposable Redis 7 `noeviction` + PG18): **`28/28` pass (`0` fail, `0` skip)**; disposable infra removed cleanly.
- **Auth-to-Messaging durable account revocation (Task 5, local only — NOT wired into live `server.js`)**: Added `proto/messaging.proto` (+ copies in `messaging-service` and `auth-user-service`), proposed unapplied `services/messaging-service/migrations/004_proposed_account_lifecycle.sql`, `src/services/accountRevocation.js`, `src/grpc/messaging.server.js` (TLS, distinct 64-hex `AUTH_TO_MESSAGING_GRPC_KEY`, RPC allowlist), optional enforcement hooks in `socket.server.js` (cluster-wide `io.in(room).disconnectSockets(true)` on revoke) and `auth.middleware.js`, and `tests/account-revocation.test.mjs` (`2/2` pass). Live rollout awaits `AUTH_TO_MESSAGING_GRPC_KEY`, Messaging TLS cert, `004` DB approval, and Auth-side `messaging.client.js` dispatcher. Async pre-notification blind window remains documented.
- **Group calling, Auth outbox & blocked test (Tasks 4, 6, 8)**: Group calling/lifecycle/contract regressions **`75/75` pass**. Auth `003_proposed_account_lifecycle_outbox.sql` remains unapplied pending DB-owner approval (`server.js` hook ready behind `AUTH_LIFECYCLE_OUTBOX_ENABLED=true`). Restored `services/media-service/node_modules` from existing lockfile (`npm ci --omit=dev`, `134` pkgs, zero upgrades); **`cross-service-mesh.test.mjs` PASSED (`1/1`)** → Auth suite now **`40/40`**.
- **Desktop/Android calling & release prep (Tasks 7, 9, 10)**: Captured `livekit-wss-ca.pem` SHA-256 fingerprint (`88:55:08:A4:FC:9C:A1:EF:88:CF:3B:F7:95:42:6F:7E:74:00:47:F1:4A:31:EB:CE:93:83:38:5C:1D:AE:38:EE`), documented Windows/Android CA trust + removal, `VMnet8` `192.168.225.1:17881/tcp` reachability gate (emulator stopped — verify before editing `livekit.yaml`), scoped firewall & rollback, 16-item demo matrix on fixture `3eee1c1c-...`, logical commit plan, and minimal APISIX + GitHub Actions CI plan.
- **Tracker retained**: `CU-03/04/05/06/07/08/14/15` **Done**; `CU-09` and `CU-16` **None**.

## Phase 8 distributed Messaging Redis and integration hardening, 2026-12-29

- **Dedicated Messaging Redis (feature-flagged, default OFF, NOT deployed to running stack)**: Added [compose.messaging-redis.yaml](../compose.messaging-redis.yaml) pinned to verified digest `redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe` (`--maxmemory 192mb --maxmemory-policy volatile-ttl --save "" --appendonly no`, private `MESSAGING_REDIS_PASSWORD` from gitignored `.env.messaging-redis`, `REDISCLI_AUTH` healthcheck, zero published ports, internal `circleup-network`, separate `circleup-messaging-redis-data` volume; LiveKit Redis untouched). Added `redis@4.7.1` + `@socket.io/redis-adapter@8.3.0` to `services/messaging-service/package.json`.
- **Implementation**:
  - `src/config/redis.js`: 3 dedicated clients (`pubClient`, `subClient`, `cmdClient`), bounded initial connect timeout (`Promise.race` against `connectTimeoutMs`), sanitized error handlers, key prefix `cu:msg:`, `checkRedisReadiness`, idempotent graceful `close()`.
  - `src/socket/redisPresence.js`: Per-socket expiry timestamps inside per-user Redis HASH (NOT a single user TTL), atomic Lua `connect`/`heartbeat`/`disconnect`/`finalizeOffline`/`count`, cross-instance grace cancellation, per-instance heartbeat & graceful `cleanupOwnedSockets()`.
  - `src/socket/redisTyping.js`: Atomic Lua `SET PX` + `NX PX` throttle, cross-instance stop/expire verification, never stored in PostgreSQL.
  - `src/socket/redisRateLimit.js`: Atomic Lua `INCR` + `PEXPIRE` covering `ws:connect`, `conversation:join`, `message:send`, `receipt`, `typing`, `conversation:sync`, `auth:refresh`, and REST global/read/write limiters. Security-critical buckets **fail closed** (`503 RATE_LIMIT_UNAVAILABLE`); `typing`/presence degrade safely.
  - `src/socket/socket.server.js`, `src/app.js`, `src/routes/messaging.routes.js`, `src/server.js`: Async adapter wiring, `ws:connect` handshake limit, `/ready` reports `database` + `redis` (`DISABLED`/`UP`/`DOWN`), PostgreSQL remains authoritative for messages/idempotency/RLS.
- **Auth lifecycle outbox review (`003_proposed_account_lifecycle_outbox.sql`)**: Fixed missing startup/shutdown wiring in `services/auth-user-service/src/server.js` (starts `createLifecycleOutboxDispatcher` strictly when `AUTH_LIFECYCLE_OUTBOX_ENABLED=true`, default OFF). Verified `FOR UPDATE SKIP LOCKED`, stale-lease recovery, backoff retries, and trigger atomicity. Noted Messaging also needs durable revocation notification to disconnect active sockets between JWT expiry/refresh; async blind window remains open. Auth `003` NOT applied to shared DB.
- **Android ICE recommendation**: Prefer virtual-adapter-only `VMware Network Adapter VMnet8` (`192.168.225.1`, `17881/tcp`, Private firewall profile scoped to adapter) over physical Wi-Fi (`172.20.107.198`) or `0.0.0.0`; Android User CA trust required for `wss://localhost:17443`. No network/firewall/cert changes applied.
- **Portable test fixes**: Fixed raw Windows-path `await import(...)` using `pathToFileURL` across 7 older Group/Auth test files and replaced `/tmp` + hardcoded `./certs/circleup-ca.pem` in Auth `group-client.test.mjs`/`location-client.test.mjs` with `os.tmpdir()` + `AUTH_TEST_CERT_DIR`.
- **Regressions & tracker**: Messaging full suite (disposable Redis 7 + PG18) **`25/25` pass (`0` fail, `0` skip)** — caught & fixed bounded Redis startup connect timeout, `io.local.disconnectSockets(true)` (preventing cluster-wide disconnects on single-replica shutdown), and `closingServer` disconnect-handler race; Group full suite **`97/97` pass**; Auth portable suite **`39/39` pass** (`cross-service-mesh.test.mjs` blocked solely on uninstalled teammate `media-service/node_modules`); Member frontend **`lint=0`, `test=10/10`, `build=0`**; `compose.messaging-redis.yaml`, `docker-compose.yml`, and `compose.livekit.yaml` `config --quiet` exit `0`; `git diff --check` exit `0`. All 9 running containers untouched (`0` restarts). Tracker retained: `CU-03/04/05/06/07/08/14/15` **Done**; `CU-09` and `CU-16` **None**.

## Phase 7.1 authenticated calling and lifecycle cutover, 2026-12-29

- **Canonical `group.proto` & Auth-to-Group lifecycle**: Expanded `proto/group.proto` (synced across all 4 peer copies: `auth-user`, `location`, `media`, `messaging`) with service-only `NotifyAccountLifecycle` (`AccountLifecycleStatus`, `NotifyAccountLifecycleRequest`/`Response`). Fixed Auth `CheckUserStatus` to allow `group-service` (`withGroupMediaOrMessagingServiceAuth`; `GetUserDetails` stays Media/Messaging-only). Group `grpc.auth.js` restricts `NotifyAccountLifecycle` strictly to `auth-user-service` (`AUTH_ALLOWED_METHODS`). Added `createSupabaseLifecycleStore(db)` + atomic `record_account_lifecycle_event` RPC in `017_proposed_account_lifecycle.sql`, wired `evictUserCalls` + `drainPendingLifecycleEvents()` in `calls/service.js`/`http.js`/`server.js`. Added local-only `services/auth-user-service/migrations/003_proposed_account_lifecycle_outbox.sql` (**NOT applied to shared DB** — awaiting separate approval) + `src/services/lifecycleOutbox.js` + `notifyAccountLifecycle` client helper. PG18 rehearsal passed for both (`GROUP_017_REHEARSAL_OK`, `AUTH_003_REHEARSAL_OK`). Applied Group `017` to shared DB (`RLS=t`, `idx_lifecycle_events_pending`, `service_role`-only table & RPC grants). Pre-notification blind window remains documented (async outbox/network lag, not 0ms).
- **Local TLS/WSS signaling proxy (`livekit-wss`, `f83a9681ec67`)**: Added zero-dep `livekit/wss-proxy.mjs` (query-string-free logging, real upstream status logging) and `livekit-wss` in `compose.livekit.yaml` (`127.0.0.1:17443` → `http://livekit:7880`, CA private key kept outside container mount dir at `%LOCALAPPDATA%\CircleUp\livekit-wss-ca\`). Verified `TLSv1.3`, `SAN: DNS:localhost, IP Address:127.0.0.1`, untrusted default store rejected (`UNABLE_TO_VERIFY_LEAF_SIGNATURE`), hostname mismatch rejected (`ERR_TLS_CERT_ALTNAME_INVALID`), WSS upgrade canary `401`, `0` canary/`access_token=` log hits. Note: installing `livekit-wss-ca.pem` into Windows `CurrentUser\Root` / Android User CA store requires explicit user approval/action.
- **Scoped Group calling activation (`b2bca04b-142d-4e59-a807-1a51cd5ba88b` only)**: Added `LIVEKIT_INTERNAL_URL` (`http://livekit:7880`) and fail-closed `LIVEKIT_ALLOWED_GROUP_IDS` server-side allowlist in `calls/http.js` + `calls/service.js` (`NODE_ENV=production` preserved, `wss://` enforced). Enabled `VOICE_CALLS=t`/`VIDEO_CALLS=t` **only** on `b2bca04b-...` (`398a0d95-...` untouched: `VIDEO_CALLS=f`, `VOICE_CALLS=t`). Preserved rollback tags `circleup-rollback/group-service:phase61-gen-cb471a00f293` and `circleup-rollback/auth-user-service:phase4-50f0e488c934`. Recreated **only** `auth-user-service` (`5f283a2194ff`, `circleup-auth-service:phase71-lifecycle`) and `group-service` (`6ddb9cbd03f4`, `circleup-group-service:phase71-calling`) via `docker-compose.override.yml` + gitignored `.env.livekit-group`. All 7 other containers untouched; **9/9 containers healthy/running, `restarts=0`**.
- **Live E2E authenticated calling acceptance (desktop Chrome, SPKI-pinned to `livekit-wss.crt`)**:
  - Live gRPC: `Group -> Auth CheckUserStatus` `OK` (`exists:true, active:true`); `Auth -> Group NotifyAccountLifecycle` malformed payload `INVALID_ARGUMENT (3)` / bad key `UNAUTHENTICATED (16)`; `Media -> Group NotifyAccountLifecycle` `PERMISSION_DENIED (7)`.
  - REST authz: unauth `401`; unrelated `398a0d95-...` (`VOICE_CALLS=t` in DB) rejected `403 "Calling disabled"` on `/active` and `POST /calls`.
  - **Voice** (`faa65fde-3ce3-4c31-885d-0632a70891f3`): `wss://localhost:17443`, `ttl=60`, initial `canPublish/canSubscribe=false` → signed webhook upgraded `true`, `audioBytes: 17641 / 36122`, `videoFrames: 0 / 0`, mic toggle, leave `200`, member end `403`, rejoin `200`, owner end `200`.
  - **Video** (`b11e9635-dd99-42a5-b525-2234b75e142d`): initial `false` → upgraded `true`, `audioBytes: 12198 / 36650`, `videoFrames: 54 / 61`, mic & cam toggles, leave `200`, member end `403`, rejoin `200`, owner end `200`.
  - Webhooks: **`42` `204`**, **`0` `404`**. Logs: **`0`** issued token snippet / `access_token=` leaks across Group, Auth, `livekit-wss`, and LiveKit. DB: `activeSessions=0`, all 4 `call_participants` `connected=false, revoked=true`, `lifecycleCount=0`.
- **Android WebRTC ICE gate**: Unchanged loopback-only config (`127.0.0.1:17881`) cannot transport emulator WebRTC media (`CircleUp_Test_Device` Chromium Mobile rejects `127.0.0.1` ICE candidates). Stopped at the LAN/firewall/TURN approval gate (6 items documented in final report). Password-form login remains pending private synthetic password.
- **Regressions & invariants**: Group tests `92/92` runnable on Windows (`grpc-integration`/`rest-security-hardening` hit pre-existing raw Windows-path `ERR_UNSUPPORTED_ESM_URL_SCHEME`); Auth `lifecycle-outbox` `3/3` (same pre-existing Windows-path/cert-path issue on 5 older files); frontend Member app `lint=0`, `test=10/10`, `build=0` (added `useEffect` local video attach in `LiveKitCallModal.jsx`); `git diff --check` exit `0`. All 5 health + `/ready` `200`; Group storage `379 / 104857600 / 104857221` (`usage_available=true`); Messaging `messaging_app`, `rolbypassrls=f`, `13` RLS policies, direct `2`, group `3`; worker `g2lMatch=true`, `hasDeprecatedAlias=false`, outbox `3` `done`/`0` leased; Location legacy `4` live `NULL`, `2` pins `NULL`, `0` active fixture; Redis AOF `ok` (`DBSIZE=8`). Tracker retained: `CU-03/04/05/06/07/08/14/15` **Done**; `CU-09` and `CU-16` **None**.

## Phase 7 Messaging security cutover and LiveKit voice/video calling, 2026-12-29

- **Messaging least-privilege cutover (`51b7f3e62fcf`, `circleup-messaging-service:phase7-rls`)**: Aligned `services/messaging-service/src/proto/group.proto` with canonical `proto/group.proto`. Tightened `get_conversation_type_and_group` in `003_proposed_least_privilege_rls.sql` (direct convs restricted to active participants). Backed up live metadata (`scratch/phase7_msg_backup_before.txt`), tagged rollback `circleup-rollback/messaging-service:phase6-reliability-e1cbc8cc4263`, re-passed **19/19** isolated PG18 tests. Applied `003`, provisioned `messaging_app` (`LOGIN NOBYPASSRLS`, 192-bit CSPRNG password, never printed), confirmed Supabase Session pooler accepted `messaging_app.mrvfopnureooienbeumr` (`verify-full` TLS), updated only `MESSAGING_DATABASE_URL`, and recreated only `messaging-service`. Live container verification: `current_user=messaging_app`, `bypass_rls=false`, `is_super=false`, `13` RLS policies active, `0` rows on missing actor / outsider, `ctx_after_commit=null`, `ledger_denied=true`, `ddl_denied=true`, `delete_denied=true`, `/health` `200`, warm `/ready` `200`, direct `2`, group `3`, Socket.IO reconnect `true`.
- **Live membership-generation acceptance (`3eee1c1c-e0f7-4edf-87c4-c1ae80ff2a4b`)**: Controlled single live-location session (`try/finally` stop) verified `POST /start` `200`, `PATCH /update` `200`, member `GET /live/:groupId` `200` (updated coords), `POST /stop` `200`, stored `membership_id` matched trusted Group `group_members.id` on start & patch, spoofed body `membershipId`/`membership_id` ignored, raw `membership_id` not leaked in REST, legacy counts preserved (`4` live `NULL`, `2` pins `NULL`, `0` active fixture rows). `LOCATION_ENFORCE_MEMBERSHIP_GENERATION=false` retained pending legacy-row policy.
- **Group migration `016_group_calls.sql`**: Rehearsed cleanly on ephemeral PG18 (`016_REHEARSAL_AND_ROLLBACK_OK`, incl. `one_open_call`, `CU403` video flag guard, group delete `SET NULL`, `anon` denied, ordered non-`CASCADE` rollback), backed up shared metadata, and **Applied** (`APPLY_016_EXIT=0`). Verified `call_sessions`, `call_participants`, `one_open_call`, `call_allowed`, `guard_call_admission` (`O`), `guard_call_state` (`O`), `service_role`-only grants, and `VIDEO_CALLS=f` untouched. `LIVEKIT_ENABLED=false` stays off on shared Group.
- **LiveKit `v1.14.1` + Redis 7 AOF (`compose.livekit.yaml`, `livekit/livekit.yaml`)**: Both containers healthy (`7688acf8ca48`, `7c8485b03adf`, Redis internal-only w/ AOF `appendfsync always`, `noeviction`, limits, volume `circleup-livekit-redis-data`). Private CSPRNG `.env.livekit` (gitignored). Verified `auto_create: false`, same-second `nbf=T`/`cutoff=T+1` → `401 invalid token: revoked`, fresh rejoin `T+1` → `200`, absent participant → `401`, `2` Redis keys survived controlled Redis + LiveKit restart (`401`/`401`), `exp - 120s` → `401 token is expired`, `0` canary/secret/`access_token=` leaks in LiveKit `info` logs.
- **WebRTC ICE-TCP fix & two-user acceptance**: Diagnosed Windows Docker Desktop WSL2 UDP NAT failure (`local 127.0.0.1:17882 udp` vs host LAN candidates, `0` replies). Switching `livekit.yaml` to **ICE-TCP-only** (`tcp_port: 17881`, `node_ip: 127.0.0.1`, zero UDP port, zero firewall changes, zero public ports) achieved real bidirectional desktop Chrome media (`livekit-client@2.26.3`, synthetic devices):
  - **Voice**: `audio: [15840, 19200]`, `video: [0, 0]`, `muteToggled: true`, `reconnected: true`, `memberLeftCleanly: true`, `wrongRoomRejected: true`, `room_deleted: true`.
  - **Video**: `audio: [30240, 34080]`, `video: [8, 12]`, `muteToggled: true`, `camToggled: true`, `reconnected: true`, `memberLeftCleanly: true`, `wrongRoomRejected: true`, `room_deleted: true`.
  - **Android 15 emulator (`CircleUp_Test_Device`)**: Chrome Mobile `124.0.0` reached LiveKit signaling over `adb reverse tcp:17880`, but ICE-TCP media failed (`ConnectionError: could not establish pc connection`, loopback `127.0.0.1:17881` host candidate rejected on Android emulator stack). Requires non-loopback LAN/TURN/TLS for emulator/cross-device media.
- **Auth-to-Group lifecycle notifications (local only — NOT wired to `proto/group.proto` or running Auth/Group)**: Added `services/group-service/src/calls/lifecycle.js`, proposed `017_proposed_account_lifecycle.sql`, and `services/group-service/tests/account-lifecycle.test.mjs`. Group calling + lifecycle tests: **33/33 passed** (incl. canary log-redaction on `requestId.js`). Pre-notification blind window remains documented (async outbox/network lag, not 0ms).
- **Member frontend LiveKit UI**: Installed `livekit-client@2.26.3`, added `callService.js` (memory-only tokens) and `LiveKitCallModal.jsx`, integrated active-call polling & buttons into `ChatWindow.jsx`. Lint **`0` errors**, tests **`10/10`**, production build **`exit 0`**.
- **Regressions & tracker**: All 5 backend services + Messaging `/ready` + LiveKit + Redis `200`/`healthy`, worker `g2l_match=true`, deprecated key absent, Group storage `379 / 104857600 / 104857221` (`usage_available=true`). Retained `CU-03/04/05/06/07/08/14/15` **Done**; retained `CU-09` and `CU-16` **None**.

## Phase 6.1 coordinated security cutover and cleanup worker recovery, 2026-12-29

- **Membership-generation protection completed & deployed**: Added backward-compatible `optional string membership_id = 3` to canonical `proto/group.proto` and aligned copies (`location-service`, `media-service`, `auth-user-service`; note pre-existing drift in `messaging-service/src/proto/group.proto` left untouched outside scope). Group `CheckMembership` now returns `membership_id` from `group_members.id`. Location `authorizeGroupMember` extracts trusted `req.membershipId` strictly from Group gRPC (ignoring client input) and plumbs it into `startLiveLocation`, `updateLiveLocation` (scoped by `.eq('membership_id', membershipId)` so cross-generation/legacy-`NULL` adoption is blocked), and `createLocationPin` (never exposing raw `membership_id` in REST responses). `stopMemberLocation` always scopes by `.eq('membership_id', membershipId)` whenever supplied (even with `LOCATION_ENFORCE_MEMBERSHIP_GENERATION=false`) to prevent stale jobs from deleting rejoined or legacy-`NULL` rows. `locationCleanup.js` routes both missing and malformed UUID `membership_id` values to `review_location_cleanup` with `014` fallback. Group+Location acceptance tests: **73/73 passed** (`0` fail/skip).
- **Migrations applied (approved scope only)**: Backed up live `014` defs/grants/triggers/aggregates (`scratch/phase61_db_backup_before.txt`). Pre-migration Location aggregates: `4` active `live_locations`, `2` `location_pins`. Rehearsed Location `001_add_membership_generation.sql` on ephemeral PG18 (apply, idempotent re-apply, rollback). Quiesced worker (`stop -t 50`), Group (`stop -t 25`), and Location (`stop -t 25`); verified `3` `done`, `0` open, `0` leased, `0` active txns. Applied Group `015_location_cleanup_review.sql` and Location `001_add_membership_generation.sql` (`lock_timeout='5s'`, exit `0`). Verified `review_location_cleanup(uuid,uuid,text)`, `claim_has_unsupported_guard=t`, grants strictly `postgres`/`service_role`, outbox intact (`3` `done`, `0` open), nullable `membership_id` columns & indexes created, zero speculative backfill (`4/4` live, `2/2` pins remain `NULL`). Note: restoring `014` functions does not reverse terminal `review` row outcomes.
- **Coordinated cutover & verification**: Preserved rollback tags `circleup-rollback/group-service:phase51-storage-6174d501ebe2` (`6174d501ebe2`) and `circleup-rollback/location-service:phase4-acef75bae02e` (`acef75bae02e`; worker `92a548632f50` original image absent, filtered filesystem snapshot `ed6419cb33b3` retained). Built `circleup-group-service:phase61-gen` (`cb471a00f293`) and `circleup-location-service:phase61-gen` (`d5deb8c46d63`). Recreated only Group (`25c4a6363691`), Location (`8daf2b94b98e`, `LOCATION_ENFORCE_MEMBERSHIP_GENERATION=false`), and worker (`0c1605c8a9ed`, `env_file: ./services/group-service/.env`, no deprecated `AUTH_SERVICE_GRPC_KEY`, `worker_g2l_matches_location=true`). Auth (`b91a3f5770ec`), Media (`2dcfe2a47111`), and Messaging (`812e78d91368`) unchanged. Non-mutating worker TLS/auth probe returned `INVALID_ARGUMENT (3)` (good key) and `UNAUTHENTICATED (16)` (bad key). All 5 health endpoints + Messaging `/ready` returned `200`; Group storage `379 / 104857600 / 104857221` (`usage_available=true`, unauth `401`); Group list `1`, members `2`, pins `1` (unauth `401`), direct `2`, group `3`, media `1`.
- **Messaging least-privilege local implementation (NOT deployed to shared DB)**: Added `setTransactionActor`/`withActorTransaction`/`runInActorTransaction` (`set_config('app.current_user_id', $1, true)`) across `db.js`, all 3 repositories, `messaging.service.js`, and 3 Socket.IO `listActiveParticipantIds` calls. Updated proposed `003_proposed_least_privilege_rls.sql` with `LOGIN` provisioning runbook comment (`NOLOGIN` kept in Git), explicit `WITH CHECK` clauses, non-recursive `is_active_group_owner` owner-moderation soft-delete policy, `has_any_participant` policy helper (fixing real `INSERT ... RETURNING *` `42501` error!), and narrow `get_conversation_type_and_group` / `sync_verified_group_conversation` helpers. Ephemeral PG18 full Messaging suite (7 files incl. `least-privilege-rls.test.mjs` w/ `max: 1` pool isolation and all 7 previously skipped DB-backed tests): **19/19 passed** (`0` fail/skip). Shared Messaging DB roles/RLS/credentials unchanged pending separate cutover approval.
- **Android password-form gap**: `CircleUp_Test_Device` shut down cleanly (`exit 0`, no SDK/AVD reinstall). Password-form submission remains pending private owner supply of the existing synthetic password (not reset/printed/stored).
- **Phase 7 LiveKit readiness**: LiveKit stays disabled (`LIVEKIT_ENABLED=false`), Redis undeployed, Group `016` unapplied. Verified `livekit-server-sdk@2.21.0`, `livekit-client@2.26.3`, `demo/livekit.yaml` (`livekit/livekit-server:v1.14.1` `token_revocation.enabled: true`, `ttl: 11m10s`, `room.auto_create: false`), and Group Phase 7 `calls/service.js` (`nowSec + 1` cutoff, unconditional absent `leave` eviction, `pendingRevocations` retry). Remaining blockers before production calling: Auth suspension/deletion push notifications (closes pre-notification blind window), APISIX/NGINX signaling `?access_token=` log redaction, real-device cross-laptop ICE/TURN/WSS verification, and Redis AOF for multi-node revocation persistence. `PlaceholderCallModal.jsx` remains a UI placeholder.
- **Excel tracker**: `CU-05` and `CU-15` updated to **Done**. `CU-03`, `CU-04`, `CU-06`, `CU-07`, `CU-08`, `CU-14` remain **Done**. `CU-09` and `CU-16` remain **None**.

## Phase 6 runtime reliability, cleanup prep and security recovery, 2026-12-29

- **Messaging `phase6-reliability` deployed**: Fixed unhandled `pg-pool` idle-client `'error'` crashes in `services/messaging-service/src/config/db.js` (sanitized `attachPoolErrorHandler`, bounded `connectionTimeoutMillis`/`query_timeout`/`idleTimeoutMillis`/`keepAlive`, broken-socket `client.release(destroyError)` in `withTransaction`, idempotent `closeDbPool()`, `checkDbReadiness()`). Added sanitized `503 DATABASE_UNAVAILABLE` mapping in `error.middleware.js` and `GET /ready` in `app.js` (preserving `GET /health` as fast liveness). Added `services/messaging-service/tests/db-reliability.test.mjs` (`6/6` pass; `13/13` across Messaging offline suite). Tagged rollback `circleup-rollback/messaging-service:phase3-fe306410dfc2`. Built `circleup-messaging-service:phase6-reliability` and recreated **only** `messaging-service` (`812e78d91368`, `--force-recreate --no-deps --no-build`). Verified `/health` `200`, `/ready` `200`, conversations `200` (`2`), direct `200` (`2`), group `200` (`3`), Socket.IO connect + reconnect (`distinctIds=true`), `0` restarts during observation. All 5 other container IDs unchanged.
- **Unintended invitation revoked**: Verified `4f42e079-cedb-47de-96d1-f09bcf50fdaa` (`b2bca04b-...`, `LINK`, `PENDING`, Owner A, `2026-12-29 11:18:15.646471+00`). Revoked via `PATCH /api/invitations/4f42e079-.../revoke` (`HTTP 200`). Verified DB status `REVOKED`, original `7d25db8f-...` remained `ACCEPTED`, memberships remained `OWNER:1, MEMBER:1`, and `POST /accept` as B returned `404`.
- **Android emulator internet & media thumbnail resolved**: Root cause of offline banner was Android 15 emulator `wlan0` (`10.0.2.16/24`) lacking an IPv4 default route while `eth0` held `default via 10.0.2.2`. Running `adb -s emulator-5554 shell svc wifi disable` (zero firewall/TLS changes) restored DNS (`mrvfopnureooienbeumr.supabase.co -> 172.64.149.246`), direct Chrome HTTPS (`HTTP 401`), and signed Supabase Storage thumbnail decoding (`complete=true, naturalWidth=64, naturalHeight=64`). Repeatable startup documented in `docs/PROJECT_STATUS.md`. Password-form submission still requires owner-supplied private password input (not stored/reset).
- **Cleanup worker recovery prep (no restart)**: Worker `1fb20b6a72fd` (`92a548632f50`, `restarts=0`, `location-service:50053`, CA mount `circleup-ca.pem:ro`, legacy deprecated `AUTH_SERVICE_GRPC_KEY` still in runtime env) has `WORKER_G2L_HEX64=true`, `MATCHES_DEPLOYED_LOC=false`; current Group `.env` matches Location (`GROUP_ENV_G2L_MATCHES_LOC=true`). Outbox re-verified: `3` `done`, `0` open. Race prevention requires quiescing Group delete/member-leave producers before cutover (not relying on a zero-open-row snapshot alone).
- **Membership-generation protection (local, NOT deployed)**: Added backward-compatible `optional string membership_id = 3` to canonical `proto/location.proto` and `services/location-service/src/proto/location.proto`; updated `services/group-service/src/grpc/location.client.js`, `locationCleanup.js` (missing `membership_id` routed to `review_location_cleanup(..., 'missing_membership_id')` w/ 014 fallback), `services/location-service/src/grpc/location.server.js` (opt-in `LOCATION_ENFORCE_MEMBERSHIP_GENERATION=true`), and `location.service.js` (`membershipGuard` + conditional `.eq('membership_id', membershipId)`). Added proposed non-applied `services/location-service/migrations/001_add_membership_generation.sql`. Regression tests: Group (`group-hardening` + `grpc-contract` w/ proto match) and Location (`service-auth` 10/10, `grpc-integration` 3/3, `membership-generation` 2/2) all passed.
- **Migration 015 & Messaging least-privilege RLS rehearsed on isolated local PostgreSQL 18 (torn down afterward; shared DB untouched)**:
  - Group `014` → `015` → rollback `014` passed: `review_location_cleanup` & `unsupported_operation` guard installed (`service_role` EXECUTE `t`, `anon` `f`), unsupported job auto-moved to `review`, manual `review` RPC returned `t`, rollback reverted function while preserving `2` `review` rows.
  - Messaging `001` + `002` + proposed non-applied `services/messaging-service/migrations/003_proposed_least_privilege_rls.sql` initially reproduced classic `42P17` RLS infinite recursion on `conversation_participants`; fixed with `SECURITY DEFINER` `is_active_participant(uuid, uuid)` (`search_path=''`). Verified `messaging_app` (`NOBYPASSRLS`) executed `send_message_tx` (`1|false`), outsider saw `0` messages, and `SELECT schema_migrations`, `CREATE TABLE`, and `DELETE FROM messages` were all `DENIED (permission denied)`.
- **Pooler-to-DB TLS**: `pg_stat_ssl=f` remains an observed backend-hop fact behind Supavisor; provider confirmation is required to attest internal VPC encryption (do not claim end-to-end TLS from client `verify-full` alone).
- **Excel tracker**: `CU-03`, `CU-04`, `CU-06`, `CU-07`, `CU-08`, `CU-14` retained **Done**. `CU-05`, `CU-09`, `CU-15`, `CU-16` retained **None**.

## Phase 5.1 final acceptance and Android emulator recovery, 2026-12-29

- **Live-location PATCH acceptance (`3eee1c1c-e0f7-4edf-87c4-c1ae80ff2a4b`)**: Verified `frontend/member-app/src/services/locationService.js` and `services/location-service/src/routes/location.routes.js` both use `PATCH /location/update`. Live run: pre-count `0`, `POST /location/start` `200` (`12.9716, 77.5946`), `PATCH /location/update` `200` (`12.9721, 77.5952`), member B `GET /location/live/:groupId` `200` (updated coords), unauth/bad-JWT `401`, B spoofed `userId` `404` (owner row intact, total rows `1`), `POST /location/stop` `200`, post-count `0` in `location_service.live_locations`.
- **Group storage deployment**: Preserved rollback tag `circleup-rollback/group-service:phase3-15e8a75-5a65aaccff86` (`5a65aaccff86`). Built `circleup-group-service:phase51-storage` (`6174d501ebe2`) and recreated **only** `group-service` (`6e51d1ff0f44`, `--force-recreate --no-deps --no-build`). Verified `/health` `200`, `/api/groups` `200`, `/members` `200` (`2`), `/storage` `200` (`usage_available=true`, `used_bytes=379`, `limit_bytes=104857600`, `available_bytes=104857221`, `over_limit=false`), unauth/bad-JWT `401`, Media REST `379`, and Group→Media TLS gRPC `GetGroupStorageUsage` `379`. All other 4 API container IDs and cleanup worker `1fb20b6a72fd` (`92a548632f50`) remained unchanged; Messaging `dddfb41446a1` auto-restarted once (`11:01:50Z`, `restarts=1`, now healthy) due to an unhandled `pg-pool` idle `'error'` event (`Connection terminated unexpectedly` — `db.js` lacks `pool.on('error', ...)`).
- **Android emulator recovery**: Downloaded official `cmdline-tools` rev `24.0` (SHA-1 verified `967ec3b35648fec8bb5720e2745b04073767a1ce`) into `Sdk\cmdline-tools\latest`; installed `system-images;android-35;google_apis;x86_64` via official `sdkmanager` rev `19` (scratch copy) using the **already-accepted** `android-sdk-license` (no auto-accepted new license). Created and configured AVD `CircleUp_Test_Device` (`pixel_6`, `x86_64`, `2048 MB` RAM, `2` cores, `4096M` data, WHPX `accel`). Booted Android 15 (`emulator-5554`), Chrome `124.0.6367.219`, `adb reverse` on `5173/5001/3002/5000/5004/5005`. Existing Vite PID `37248` listened on IPv6 `[::1]:5173` only, so started IPv4 Vite (`127.0.0.1:5173`, `--bypass-lock`) for `adb reverse`.
- **Android Chrome E2E (`412×786`, responsive web app — not native APK)**: All 6 reversed ports `HTTP 200`; all 8 authenticated browser CORS API checks `200` (incl. `379` storage, `1` pin, `1` media, `2` direct, `3` group); WebSocket `101`; `0` CORS/JS errors; `0` horizontal overflow. UI verified Login screen, Profile (`cu-a-...`), Group chat (`3,4,5`), Group Info (`2` members, `379 B / 100.00 MB`), Direct chat (`1,2`), Media vault (`379 B`, `1` item), Location pin (`0.0123, -0.0457`), session reload on `/app`, and UI `Sign out` clearing `localStorage`. Caveats: (1) password form submission not re-run (Phase 4 password not on disk; session minted via admin `generate_link` without password reset/email); (2) emulator Wi-Fi reported *No internet connection*, leaving the external Supabase Storage `<img>` thumbnail unloaded; (3) one stray pointer click during the closing Group Info drawer hit `Create Invitation`, creating **1 unintended `PENDING` LINK invitation** in `b2bca04b-142d-4e59-a807-1a51cd5ba88b` (all other fixture row counts unchanged; left untouched pending approval).
- **Cleanup worker & production blockers (read-only)**: Worker `1fb20b6a72fd` (`92a548632f50`, `restarts=0`) unchanged; `WORKER_MATCHES_LOC=false`, `GRP_MATCHES_LOC=true`, `WORKER_SUPA_MATCHES_GRP=true`; outbox `3` `done`, `0` open; Group `015` still `Not applied` (`review_location_cleanup=f`, `claim_guard=f`); `locationCleanup.js` does not pass `membership_id`. Preserved open blockers: Messaging `db.js` missing `pool.on('error', ...)` handler, privileged Messaging `postgres` role, missing role-specific RLS policies, historical credential remediation/old-worker copy, LiveKit participant token revocation, and Supavisor pooler-to-DB plaintext hop (`pg_stat_ssl=f`).
- **Regression tests**: Group (`storage-report` 3/3, `grpc-keys` 5/5, `rest-auth` 4/4, `group-hardening` 4/4, `grpc-contract` 39/39 w/ proto check) and Location (`service-auth` 10/10, `grpc-integration` 3/3) all passed. Frontend unchanged (no re-lint/build needed).
- **Phase 6 order (not executed)**: (1) Add `pool.on('error', ...)` in Messaging `db.js` (prevents crash on idle Supavisor drops); (2) quiesce/verify `0` open outbox rows & reconcile worker `GROUP_TO_LOCATION_GRPC_KEY`; (3) back up `014` `claim_location_cleanup()` & apply Group `015`; (4) add `membership_id` generation guard across `location.proto`/`locationCleanup.js`/Location server; (5) apply Group `016` after isolated rehearsal; (6) wire LiveKit frontend voice/video controls + secure signaling/webhook & two-user revocation testing; (7) introduce Redis adapter + shared presence/rate limits before scaling Messaging beyond 1 replica.
- **Excel tracker**: `CU-03`, `CU-04`, `CU-06`, `CU-07`, `CU-08`, `CU-14` remain **Done**. `CU-05`, `CU-09`, `CU-15`, `CU-16` remain **None**.

## Phase 5 demonstration and recovery gates, 2026-12-29

Run 3eee1c1c-e0f7-4edf-87c4-c1ae80ff2a4b reused the two original identities and existing data. Desktop Chrome verified profile identity, both direct messages, three group messages, online and receipt indicators, two members, pin, thumbnail and full preview, refresh persistence, Settings and logout. Chrome at 390 by 844 verified login, navigation, both histories, pin and image preview without document overflow. These were browser interactions on Windows. No Android execution or native APK.

The installed emulator reports usable WHPX. ADB has no device, emulator -list-avds is empty, and the SDK android-37.1 x86_64 image contains only installer metadata. No system.img or avdmanager was found. Studio logs reference an unavailable D: drive. Once an existing usable AVD is available, select its emulator serial, use adb -s SERIAL reverse tcp:PORT tcp:PORT for 5173, 5001, 3002, 5000, 5004 and 5005, verify reverse --list and open http://localhost:5173 in emulator Chrome. Confirm Vite loopback family if reverse cannot reach IPv6 localhost. Check browser CORS, WebSocket 101, both histories, pin, media and sign-out, then remove only those mappings created for this test. No firewall or listener expansion.

The additional live session awaits approval. Both sides specify PATCH /location/update. Verify no A/group row before start. Use a short synthetic session, update once, compare B's live list and reject mismatched actors. Always stop as A and confirm zero active rows.

Group REST storage correction is local pending scoped rollout. Existing API returns usage_available=false. The candidate combined the existing authorized response with live Media RPC data and matched the 379-byte Media meter. Eight Group checks, two isolated Media quota checks, Member lint and production build passed. Keep CU-03, CU-04, CU-06, CU-07, CU-08 and CU-14 Done. CU-05, CU-09, CU-15 and CU-16 remain None. No newly completed parent.


## Phase 11.1.1 ? local Gate 1, 2026-12-30

CU-09 **Done** | CU-16 **None** | CU-90 **Done** | CU-91 **Done** | CU-92 **Partial** | CU-71 through CU-75 **Pending live acceptance**.

[Consolidated report, inventory and pending approvals](PHASE_11_1_1_REPORT.md). Expense 11, Auth 51, Group 100, Media 8, Messaging 28 and Member App 17 passed locally. Disposable PostgreSQL 17 covered Expense 001?003 and Auth 003 plus 005. Redis 7 was disposable. TLS used direct trust with temporary fixtures. No shared changes or live acceptance. Preserve the workbook and all existing containers.

## Phase 11.1.5 Gate 5 live acceptance (2026-12-30)

CU-09 **Done** | CU-16 **None** | CU-90 **Done** | CU-91 **Done** | CU-92 **Partial** | `CU-71`–`CU-73` **Done** | `CU-74`–`CU-75` **Partial**. [Summary](EXPENSE_ARCHITECTURE.md#9-phase-1115-gate-5-live-acceptance-summary-2026-12-30).
- **Approval A**: Applied `004_proposed_revoke_public_fn_execute.sql` (`anon`/`authenticated`/`service_role` `EXECUTE=false`, `expense_app=true`; ledger `001`–`004`).
- **Approval B**: Isolated group `06e5216c-86a2-40b8-b12b-8e8c68d0ff6a` (`398a0d95-...` & `b2bca04b-...` untouched at `2` members each). Live API passed: `403 FEATURE_DISABLED`, `403` non-member, `401` forged JWT, 4 split modes (`equal` INR 1,000 → `33333/33333/33334`, `exact`, `percentage`, `shares` USD 100), invalid `400`, idempotency `200`, optimistic `409`, soft-void, exact conservation (`inrSum=0`, `usdSum=0`), partial/full settlements, creditor-only confirm `403`, confirmed immutable `409`, concurrent over-settlement `[201, 409]`, Media receipt upload/download (`bytesMatch=true`)/attach/dup `409`/cross-group `404`/unlink `200`/repeat `404`/cleanup `200`, card `200`/cross-group `403`/malformed `400`, `18/18` outbox `delivered`, `18` immutable audit rows (`55000` delete blocked).
- **Approval D**: Desktop Chrome (Owner A) + Android 15 Chrome 124 (Member B, `adb reverse` incl. `5006`): `11/11` UI checks passed incl. real-time cross-user arrival without reload, `412px` zero overflow, reload persistence. Fixed `"Loading expense?"` → `"Loading expense…"` locally.
- **Approval C**: Preserved Auth rollback `circleup-rollback/auth-user-service:phase111-expense-4d7b297e6b83`; recreated Auth only (`3c901d4dee4a`, `AUTH_LIFECYCLE_EXPENSE_ENABLED=true`), enabled DB `expense=true`. Disposable `7a1db7d2-...`: unsettled `true` (Auth+Group), `v1 SUSPENDED` (`403 ACCOUNT_INACTIVE`), `v2 ACTIVE`, dup/stale ignored, settled INR `23336` + USD `2500` (`false`), `v3 DELETED` (`exp_lc_delivered=3`, `open/failed=0`), auto membership cleanup (`0`), financial history preserved (`6/18/4/18`), deleted user rejected (`400 INVALID_PARTICIPANT`).
- **Final state & open items**: `auth_users=22`, `profiles=22`, `public_media=12`, `storage_objects=22`, `cleanup_open=0`, `groups=9`, `convs=8`, `msgs=12`, `11/11` containers running (`expense-service` `restarts=7` during laptop sleep due to active `pg` `Client` missing `'error'` listener — fixed locally in `db.js`, **pending redeploy approval**). Also noted: `5.13s` cold `CheckUserHasUnsettledBalance` vs `5s` deadline, raw `[[CU_EXPENSE:...]]` sidebar preview, modal receipt UI input & forged-card chat UI re-test, single-instance `/events`. Frontend `17/17`, lint `0`, build `0`, Compose `0`/`0`, diff `0`, secrets `0`.

## Phase 11.1.4 Gate 4 runtime deployment (2026-12-30 — COMPLETE)

CU-09 **Done** | CU-16 **None** | CU-90 **Done** | CU-91 **Done** | CU-92 **Partial** | CU-71–CU-75 **Deployed; pending Gate 5 live fixture acceptance**. [Architecture](EXPENSE_ARCHITECTURE.md).
- **Runtime DB**: `expense_app` `LOGIN` provisioned privately (256-bit CSPRNG, `NOSUPERUSER`, `NOBYPASSRLS`, `NOCREATEDB`, `NOCREATEROLE`), `TLSv1.3` (`authorized: true`), `EXPENSE_DB_CA_PATH=/app/certs/supabase-root-ca.crt` mounted read-only; verified `0` access to `public.profiles`, `group_service`, `messaging_service`, `location_service`, `auth`, or `DELETE`/`UPDATE` on audit/receipts/expenses. Hardening `004_proposed_revoke_public_fn_execute.sql` rehearsed on disposable PG17 (`REPLAY_004_EXIT=0`; not yet applied to shared DB).
- **Images & rollback tags** (root `.dockerignore` added; `group-service` context `43.33kB`; `4/4` `user=node`, `0` embedded secrets; `compose.expense.yaml` fixed to network `circleup-network`):
  - `auth-user-service`: `1c6f28f66f26` (`circleup-auth-service:phase111-expense`, `4d7b297e6b83`) | rollback `circleup-rollback/auth-user-service:phase102-oauth-245c4d89a0d8` (`245c4d89a0d8`)
  - `group-service`: `068fdd929b26` (`circleup-group-service:phase111-expense`, `30b9d4ccf5c1`) | rollback `circleup-rollback/group-service:phase941-cleanup-4b3ba067631a` (`4b3ba067631a`)
  - `media-service`: `cdf4fe6ec1b3` (`circleup-media-service:phase111-expense`, `8b7908659a00`) | rollback `circleup-rollback/media-service:1.0.0-64a4d70b95a2` (`64a4d70b95a2`)
  - `expense-service`: `1811cc2e95be` (`circleup-expense-service:phase111-expense`, `84df64ee365d`, `127.0.0.1:5006->5006`, gRPC `50056` internal, `EXPENSE_GRPC_ENABLED=true`)
- **Acceptance**: **11/11** containers running (`restarts=0`, `7` unrelated unchanged), all **6** REST services `200` (Expense `/health` + `/ready` `200`, unauth `401`), **23/23** live inter-container gRPC TLS/authz/negative probes passed, `EXPENSE_OUTBOX_DRAIN_OK: 0`, `EXPENSE_LOG_SECRET_HITS=0`, `FRONTEND_BUILD_EXIT=0` (`0` real secrets in `dist/`), `AUTH_LIFECYCLE_EXPENSE_ENABLED=false`, DB `expense` destination `false`, `0` rows in all 8 Expense business tables, unrelated DB counts unchanged. Corrected preflight note: `1` pre-existing `EXPENSE_SPLITTING=true` row exists in `group_service.group_features` (`8` rows total; untouched). Next: Gate 5 approval.

## Phase 11.1.3 Gate 3 security integration (2026-12-30 — COMPLETE)

CU-09 **Done** | CU-16 **None** | CU-90 **Done** | CU-91 **Done** | CU-92 **Partial** | CU-71–CU-75 **Pending Gate 4–5 runtime & live acceptance**.
- **Expense TLS**: `%LOCALAPPDATA%\CircleUp\expense-integration-tls\expense.crt` signed privately by active Root CA (`EA:6E:76:49:...`, valid `2026-12-30` → `2027-12-30`, RSA-3072, `CN=expense-service`, `SAN=DNS:expense-service`, `CA:FALSE`, `critical Digital Signature, Key Encipherment`, `serverAuth`, serial `7DAF4C4479874291ACE4B427A55F0AF4673F7A5E`, leaf FP `AF:A1:67:48:...`, `expense.crt: OK`, `KEY_EQ_CSR=True`, `KEY_EQ_CRT=True`, user-only ACL). Stale unmounted repo copies (`services/{auth-user,media}-service/certs/circleup-ca.pem`, `E7:1A:4B:29:...`) flagged not to mount.
- **Directional credentials**: 5 new CSPRNG 64-hex keys (`EXPENSE_TO_AUTH`, `EXPENSE_TO_GROUP`, `EXPENSE_TO_MEDIA`, `AUTH_TO_EXPENSE`, `GROUP_TO_EXPENSE`) privately written to gitignored `.env` files. **15/15** pairs matched & unique; all 10 pre-existing keys unchanged; `STATUS_SECRET_LIKE_COUNT=0`.
- **Tests & hardening**: Updated `services/auth-user-service/tests/grpc-hardening.test.mjs` to generate ephemeral `os.tmpdir()` TLS fixtures when `AUTH_TEST_CERT_DIR` / local `auth-service.key` is absent (no keys copied to Git). Full TLS/allowlist/negative suite: **59/59 passed** (`Auth 8/8`, `Expense 1/1`, `Group 5/5 + 40/40`, `Media 3/3`). Drafted unapplied `services/expense-service/migrations/004_proposed_revoke_public_fn_execute.sql`.
- **Compose & invariants**: Default + override and `compose.expense.yaml` pass `config --quiet` (`read_only: true` cert mounts, `EXPENSE_GRPC_ENABLED=false`, port `50056` unpublished). Root `.dockerignore` absent (flagged for Gate 4; `group-service` uses explicit `COPY`s). **10/10** containers unchanged (`restarts=0`), `expense_app` `NOLOGIN`, `expense` destination `false`, `0` `expense` deliveries. Next: Gate 4 approval.

## Phase 11.1.2 Gate 2 controlled database deployment (2026-12-30 — COMPLETE)

CU-09 **Done** | CU-16 **None** | CU-90 **Done** | CU-91 **Done** | CU-92 **Partial** | CU-71–CU-75 **Pending live deployment (DB schema deployed; Gate 3–5 pending)**. [Full report](PHASE_11_1_2_REPORT.md).
- **Window & transport**: `2026-12-30T10:34:04.0045894Z` → `2026-12-30T11:34:04.0045894Z` (60 min, DB-owner approved). Direct IPv6 (`db.mrvfopnureooienbeumr.supabase.co:5432`) returned `ENETUNREACH` on current host (no global `::/0` route); executed via explicitly approved CA-verified Supavisor Session Pooler (`TLSv1.3`/`TLS_AES_256_GCM_SHA384` client→pooler, `pg_stat_ssl=false` internal hop).
- **Backup & snapshot**: `circleup-supabase-pre-expense-20261230T073902Z` (`2026-12-30T07:40:18Z`, `661,990` B, PG `17.12` custom dump, user-only ACL, hashes revalidated, disposable PG 17.12 restore rehearsed: `0` app-schema errors, `8` `supabase_vault`-only ignored errors, exact live parity). Exact pre-005 Auth RPC/constraint/grant snapshot saved alongside backup outside Git (`pre-auth-005-snapshot.sql`).
- **Applied**: Expense `001`–`003` atomically (`10:34:24.713Z` → `10:34:25.569Z`, `lock_timeout='5s'`, ledger `3` rows, `expense_app` `NOLOGIN`/`NOBYPASSRLS`/`NOSUPERUSER`, forced RLS on `8` tables, `10` policies incl. restrictive `expense_dispatch_only`, `3` triggers enabled, `36` CHECKs, column-level outbox/receipt grants, `0` exposure to `anon`/`authenticated`/`service_role`, `0` business rows). Auth `005` separately (`10:34:45.292Z` → `10:34:45.441Z`, destinations `group=true`, `messaging=true`, `location=false`, `expense=false`, strict `lease_token`+`leased_until > now()` fencing verified compatible with running Auth container).
- **Invariants & runtime**: Unrelated counts unchanged (`22/22`, `6` outbox/`0` pending, `12` deliveries/`0` expense, `8/12/21/9/11`, `5/2`, `7/11`, `12/22`, `4` profiles triggers), `group_service.group_features` has `0` `%EXPENSE%` rows, all **10/10** containers unchanged (`restarts=0`), all **5** REST endpoints `200` (Auth `/api/auth/test`). Minor note: `expense_service` helper/trigger functions retain default `PUBLIC` `EXECUTE` (`=X/postgres`); tables remain closed.
- **Not performed**: runtime `expense_app` password, Gate 3 CA cert / 5 directional keys, container rebuilds/restarts, `EXPENSE_SPLITTING`, fixture writes, Git commits/pushes.

## Phase 11.1.2 Gate 2 connection recovery (2026-12-30 — superseded by deployment above)

- `.env.expense-migration` is present and gitignored; its configured migration DSN stays separate from runtime configuration. No DSN or password was recorded here. Expense `services/expense-service/.env` keeps `EXPENSE_DATABASE_URL` empty; verified CA is at `services/expense-service/certs/supabase-root-ca.crt`, with `EXPENSE_DB_SSL=true` and `EXPENSE_DB_CA_PATH` set.
- The direct Supabase connection succeeded over IPv6 using Node `pg`; CA and hostname verification passed and `pg_stat_ssl=true`. Preserve the verified session-pooler configuration as fallback; no insecure mode was used.
- Read-only state: `expense_service` and `expense_app` absent; Auth 005 not applied (destination row absent, Expense constraint absent). Messaging ledger contains 001–004. Snapshot of Auth 005 affected definitions, constraints, functions, grants and migration ledger is in the local session artifact; it is not a recoverable database backup.
- Current aggregate baseline: `auth.users=22`, `profiles=22`, lifecycle outbox/deliveries/destinations `6/12/3`, Group groups/members/cleanup jobs `8/12/1`, Messaging conversations/messages `7/11`, Location live/pins `5/2`, Storage objects `22`.
- **Stop before mutation:** DB-owner approval for the verified direct path and Expense 001–003 / Auth 005 plus restricted-role scope is recorded. Still require the owner-approved recoverable backup/restore-point identifier and timestamp, and the approved UTC migration window. Auth 005 has no down file; Expense down scripts are references only. No data or schema changed. All 10 original container IDs are unchanged.

## Phase 11 Expense Management microservice (2026-12-30 — local only, pending deploy)

CU-09 **Done** | CU-16 **None** | `CU-90` **Done** | `CU-91` **Done** | `CU-92` **Partial** | `CU-71`–`CU-75` **Implemented / Pending Deploy**. [Architecture](EXPENSE_ARCHITECTURE.md) | [API](EXPENSE_SERVICE_API.md).
- Built `services/expense-service` (`REST 5006`, internal `gRPC 50056` — `50055` already owned by `messaging-service`), `proto/expense.proto`, `compose.expense.yaml`, migrations `001`/`002` (**not** applied to shared Supabase), exact BigInt split & settlement engines, TLS gRPC server/clients, and Member App Expenses UI + chat cards (`[[CU_EXPENSE:...]]`, zero `messaging_service` migration, zero demo data).
- Verified: Expense **9/9** (unit, REST security, disposable PG17 RLS/tx/idempotency/concurrency/rollback, TLS gRPC), Frontend **17/17** + lint `0/0` + build `exit 0`, `compose.expense.yaml` valid, `git diff --check` `0`, secret scan `0` hits (`134` paths), all **10/10** existing containers untouched.
- Pending approvals before live Expense cutover: apply `001`/`002` + provision `expense_app`, sign `expense.crt` + generate 5 distinct directional keys, allowlist `expense-service` on Auth/Group/Media gRPC servers, and deploy `compose.expense.yaml`.

## Phase 10.3 final Google OAuth closure (2026-12-30)

CU-09 **Done** | CU-16 **None** | `CU-90` **Done** | `CU-91` **Done** | `CU-92` **Partial**. [Closure details](GOOGLE_OAUTH_SETUP.md#phase-103-final-google-oauth-closure-2026-12-30).
- Desktop & Android Google OAuth manual sign-ins completed. `22/22` profiles, `0` duplicate emails (`...fe932d` linked reused at `06:02:55Z`; `...e768b0` Google-only from `05:43:53Z`). Auth `phase102`: `/logout` `200`, `/oauth/complete` `200`, `/me` `200`/`304`/`200`, `0` outbox errors; Messaging `CheckUserStatus` `0`, `/conversations` `200`/`304`, `3` WS connects; Group `304`/`304`/`403` non-allowlisted calling.
- Fixed `socket-realtime.test.mjs` `Promise.all` ordering assertion (exact `bSentSeq` watermark + `sender_id` check + `seq=5` receipt check when `USER_B` wins `seq=4`; prod SQL unchanged). Disposable PG17+Redis7 repeated **3x**: **`30/30` (`0` skipped)**.
- **10/10** containers running, all 6 REST health/`ready` `200`, both Redis `NOAUTH`, Auth **19/19**, Frontend **14/14** + lint `0/0` + build `exit 0`, `git diff --check` `0`, secret scan `0` hits (`125` paths). Migration `004` unapplied; Approval 3 deferred. Ready to start Expense Management.

## Phase 10.2 hardened OAuth deployment & cross-service integration (2026-12-30)

CU-09 **Done** | CU-16 **None** | `CU-90` **Partial** | `CU-91` **Partial** | `CU-92` **Partial**. [Details](GOOGLE_OAUTH_SETUP.md).
- Rollback saved (`circleup-rollback/auth-user-service:phase10-oauth-78ca22da9234`); deployed `circleup-auth-service:phase102-oauth-hardening` (`dac158fb23f3`, `--no-deps`, `OTHER_9_IDENTICAL=True`, `restarts=0`, migration `004` **unapplied**). Cold `/oauth/config` `200` `googleEnabled: true` in **`234 ms`**, `0` outbox errors.
- Isolated synthetic cross-service suite (`Owner A`/`Member B`, temp group `1a4d10cf-...` deleted `200`): non-member `404`/`403`/`403`/`403`, Group, Direct/Group Messaging + Member B RLS sync + Socket.IO + receipts, Media upload/list/download/delete, Location `/location/...` start/PATCH/pin/stop (`active=0`), LiveKit allowlisted `b2bca04b-...` **only** (non-allowlisted `403`, member-end `403`, owner-end `200`, `activeRooms=0`). Cleanup invariants: `0` temp groups, `2` fixture members, `0` open calls, `11`/`0` open outbox jobs (`4` Stop + `7` Delete `done`), `22` profiles / `0` duplicates.
- Tests: Auth **19/19**, Group **96/96**, Messaging offline **14/14**, Messaging disposable PG17+Redis7 **9/10** (`0` skipped; `socket-realtime.test.mjs:566` `Promise.all` race when `USER_B` wins `seq=4`), Frontend **14/14** + lint `0/0` + build `exit 0`, `git diff --check` `0`, secret scan `0` hits (`124` paths).
- Android `CircleUp_Test_Device` running (`task-2662`) with all 7 `adb reverse` mappings & Chrome open at `http://localhost:5173/login`. Approval 3 deferred (Google-specific live suspension/deletion unverified; Phase 9.4.1 evidence retained). Awaiting user's private Desktop re-login + Android Google sign-in.

## Phase 10.1 Google OAuth deployment & live Desktop acceptance (2026-12-30)

CU-09 **Done** | CU-16 **None** | `CU-90` **Partial** | `CU-91` **Partial** | `CU-92` **Pending**. [Matrix & Android guide](GOOGLE_OAUTH_SETUP.md).
- Supabase `external.google=true` verified. Saved rollback `circleup-rollback/auth-user-service:phase921-lifecycle-18a428180b6b` (`18a428180b6b`); deployed `circleup-auth-service:phase10-oauth` (`c7c875f38fc9`, `--no-deps`, `OTHER_9_IDENTICAL=True`, `restarts=0`, migration `004` **unapplied**).
- Live Desktop Chrome Google login succeeded (`POST /oauth/complete` `200`, `GET /me` `200`, `POST /refresh` `200`, `CheckUserStatus` `0`). DB audit: `22/22` profiles, `0` duplicate emails (`20` email-only, `1` Google-only `...e768b0` `role=user`, `1` linked `...fe932d`). Invalid email/pw login -> `401`.
- Avatar finding: both `lh3.googleusercontent.com` `=s96-c` images are valid `200` `96x96` PNGs (`1,721 B`/`114` RGB colors, `1,324 B`/`103` RGB colors, solid corners — Google's default generated letter avatar). Added `decoding="async"` + `data-avatar-mode` to `Avatar.jsx` (kept `referrerPolicy="no-referrer"`).
- Fixed locally (pending Auth redeploy approval): `ipv4first` DNS order, `10s` timeout + no 60s error caching in `oauth.service.js`, `auth_providers`/`has_password` on `/me`, `400 PASSWORD_LOGIN_NOT_ENABLED` on `/change-password` for Google-only users, and Google-only Password & Sign-In card in `ProfileView.jsx`.
- Verification: Auth **19/19**, Frontend **14/14**, lint `0/0`, build `exit 0`, `git diff --check` `0`, secret scan `0` hits (`124` paths), all 10 containers running. Next approvals: Auth redeploy for follow-up fixes, optional migration `004`, Android emulator manual Google login, and Task 5 fixture writes.

## Phase 10 real Google OAuth implementation (2026-12-30 — pending provider setup & deploy)

CU-09 **Done** | CU-16 **None** | `CU-90`/`CU-91`/`CU-92` **Pending Live**. [Setup guide](GOOGLE_OAUTH_SETUP.md).
- Confirmed Supabase `external.google=false` on `mrvfopnureooienbeumr.supabase.co`. Reuses native Supabase Auth Google OAuth 2.0 + PKCE (zero second auth system, zero client secret in Git or frontend).
- **Backend (local only; container untouched)**: Added `oauth.service.js`, `GET /api/auth/oauth/config`, `POST /api/auth/oauth/complete` (server-side verified JWT, Google provider + verified email check, escaped email collision `409`, `suspended`/`deleted` `403` + sign-out, hardcoded `role='user'`, safe `https://` avatar/name backfill, `23505` idempotency), and proposed [004_oauth_profile_provisioning.sql](../services/auth-user-service/migrations/004_oauth_profile_provisioning.sql) (PG17-verified, **not applied to shared DB**).
- **Frontend**: Added `supabaseOAuth.js`, `ContinueWithGoogleButton.jsx` (Login & Register), `AuthCallbackPage.jsx` (`/auth/callback`, StrictMode guard, URL scrub, implicit hash reject), `Avatar.jsx` `referrerPolicy="no-referrer"`, `/oauth/` in `http.js` `SKIP_REFRESH_PATHS`, and updated `.env.example` files.
- **Automated tests**: Auth **17/17**, PG17 `004` **PASS**, Frontend **13/13**. Pending: manual Google Cloud + Supabase configuration, optional migration `004` approval, `auth-user-service` rebuild/recreate approval, and live Windows/Android Chrome + 5-service Google session verification.

## Phase 9.4.1 controlled lifecycle cleanup deployment (2026-12-30)

CU-09 **Done** | CU-16 **None**. [Details](AUTH_LIFECYCLE_NOTIFICATIONS.md#phase-941--migration-018-deployed--live-automatic-cleanup-verified-2026-12-30).
- Applied `018_account_lifecycle_membership_cleanup.sql` atomically (`lock_timeout='5s'`, `017` backed up, RLS/no-`DELETE` verified, historical `orphan_owner_memberships=1` untouched). Rollback tagged `circleup-rollback/group-service:phase71-calling-51bb29643f7d` (`51bb29643f7d`). Deployed `circleup-group-service:phase941-cleanup` (`--no-deps`, `restarts=0`, `OTHER_9_IDENTICAL=True`).
- Live disposable test (`b30cfda4-...`, `5539cb9d-...` in `b2bca04b-...`): `SUSPEND v1` / `RESTORE v2` kept membership (`0` jobs); duplicate `v1` & stale `v1 DELETED` rejected (`ACTIVE v2`); `DELETE v3` (`67d9b02a-...`) auto-removed `MEMBER` (`e22c550a-...` → `REMOVED`), auto-completed `location_cleanup_outbox` (`d4b7020d-...` → `done`, `4→5`), `stopped_count=1`, blocked resurrection (`CU403 ACCOUNT_DELETED`), invariants intact (`fixture_members=2`, `orphan_owners=1`, `disp_live_left=0`, `live_all=5`, `open_calls=0`, `profiles=21`).
- Live calling smoke passed (`401`/`403`/`201`/`200`/`403`/`200`/`404`, `activeRooms=0`). Regressions: Group **94/94**, Auth **5/5**, Messaging multi-instance revocation **2/2** (`0` skipped, disposable Redis 7), Frontend **10/10** + lint `0/0`, `git diff --check` `0`, secret/token scans `0`. All 10 running / 9 healthy (`messaging-service` `restarts=2` unchanged), both Redis `NOAUTH`, all 6 HTTP/`ready` `200`.
- Remaining blockers: Deleted `OWNER` transfer policy + historical orphan `OWNER` review, physical phone / native APK / real acoustics, Supavisor `pg_stat_ssl=f`, legacy Location `NULL` rows, cold Media `>5s` storage query latency, and local sync of the 99-task OneDrive Excel tracker (never overwrite with outdated 70-task copy).

## Phase 9.4 automated deleted-user membership cleanup (2026-12-30 — local only)

CU-09 **Done** | CU-16 **None**. [Details](AUTH_LIFECYCLE_NOTIFICATIONS.md#phase-94--automated-deleted-user-membership-cleanup-local-only-not-deployed).
- Created additive [018_account_lifecycle_membership_cleanup.sql](../services/group-service/migrations/018_account_lifecycle_membership_cleanup.sql) and wired [lifecycle.js](../services/group-service/src/calls/lifecycle.js) + [invitation.service.js](../services/group-service/src/services/invitation.service.js) with owner protection (`OWNER_PROTECTED`/`REVIEW_REQUIRED`), membership-generation fencing, resurrection trigger (`CU403 ACCOUNT_DELETED`), existing `location_cleanup_outbox` reuse, pre-`018` fallback, and invitation audit preservation.
- **Disposable PG17**: `001`–`017` → `018` → idempotent re-apply → ACL/RLS → `ACTIVE`/`SUSPENDED`/stale → `DELETED` Member + `locationCleanup.js` retry → resurrection block → `OWNER` protection + transfer away → generation fencing + `identity_present` → rollback to `017` **ALL PASS**.
- **Regressions**: Group **94/94**, Auth lifecycle **5/5**, Messaging lifecycle **1/1** (`1` skipped w/o Redis/PG env), Frontend **10/10** + lint `0/0`, `git diff --check` `0`, secret scan `0`, all **10/10** containers untouched. Pending DB-owner approval (`018` apply) and Group-owner approval (`group-service` rebuild/recreate).

## Phase 9.3.2 authenticated Member App calling acceptance (2026-12-30)

CU-09 **Done** | CU-16 **None**. [Full test report](LIVEKIT_TEST_REPORT.md#phase-932-authenticated-member-app-ui-acceptance-2026-12-30).
- Authenticated React UI E2E (**Owner A** `e751676b-...` Desktop Chrome ↔ **Member B** `f4d93f63-...` Android 15 emulator Chrome 124, fixture group `b2bca04b-142d-4e59-a807-1a51cd5ba88b`, no SPKI bypass, no LiveKit config/container changes) **PASSED** after fixing 3 real defects caught by Run 1 in [LiveKitCallModal.jsx](../frontend/member-app/src/components/LiveKitCallModal.jsx):
  1. Android remote audio autoplay blocked (`audioPaused=1 → 0` via `room.startAudio()`, `AudioPlaybackStatusChanged`, and `"Enable Audio"` fallback).
  2. Stale `"Join Active Call"` button left after remote Owner `End for All` (cleared `session` and notified parent in `RoomEvent.Disconnected`).
  3. Concurrent media-activation race & mic/cam UI drift (`mediaActivating` guard, `LocalTrackPublished`/`LocalTrackUnpublished`, and syncing `micEnabled`/`camEnabled` from `room.localParticipant`).
- **Final Run 2**: Voice (`ad30eeb8-...`, Owner started) bidirectional audio (`6,431 B` Desktop / `65,004 B` Android, `audioPaused=0`), Video (`4f6726b4-...`, Member started) bidirectional audio + decoded video (`21,386 B` + `10` frames Desktop / `250,613 B` + `92` frames Android, `loss=0`, both video tiles visually verified), `12/12` mic/cam toggles, `401`/`403` authz (unauth, wrong group `398a0d95-...`, Member `End for All`), leave/rejoin, Owner-only end.
- **Cleanup & regressions**: `ACTIVE_ROOMS=0`, `open_calls=0`, `recent_still_connected=0`, `fixture_members=2`, `profiles=21` (pre-existing non-test account `fe3e3021-...`), `convs=4`, `outbox_done=4`/`open=0`, Android `CAMERA`/`RECORD_AUDIO` restored (`granted=false`, `Uid mode: ignore`), `7` `adb reverse` mappings intact, `0` token leaks, both Redis `NOAUTH`, `10/10` containers running (`9/9` healthy; `messaging-service` `restarts=2` pre-existing, all others `0`), all 5 REST + `/ready` `200` (Auth `/api/auth/test` `200`), frontend `npm test` `10/10`, `npm run lint` `0/0`, Group `calls.test.mjs` `31/31`, `git diff --check` `0`, secret scan `0`.
- **Remaining blockers**: Automated deleted-user `group_members` cleanup, physical Android phone / native APK / real audio acoustics, Supavisor `pg_stat_ssl=f`, legacy Location `NULL` rows (`4` live + `2` pins).

## Phase 12.2.4 Gate 5 Payment live acceptance & closure (2026-12-30 — COMPLETE)

`CU-71`–`CU-75` **Done** | `CU-76`–`CU-80` **PASS (recommend Done for `mock_sandbox` scope; `razorpay_test` NOT live-tested, production disabled)** | `CU-09` **Done** | `CU-16` **None**.
- **Final closed baseline (`12/12` running, `11/11` healthy + worker `running`, `restarts=0`, `7/7` REST + `/ready` `200`, `0` secrets)**:
  - Auth `5bbcf9f799a5` (`circleup-auth-service:phase1224-payclient`, `7373955d595b`; `AUTH_LIFECYCLE_PAYMENT_ENABLED=true`, DB `payment=true`, rollback `e8ff6abd7f1f` & `4d7b297e6b83`).
  - Group `544375dcd4f9` (`circleup-group-service:phase122-payment`, `4a1099534bf3`, rollback `30b9d4ccf5c1`).
  - Expense `4a482fea33b0` (`circleup-expense-service:phase122-payment`, `24ffb87de12b`, `EXPENSE_ALLOW_SANDBOX_SETTLEMENTS=false`, allowlist empty; rollback `45076f9ebf7d`).
  - Payment `fec2df6a4867` (`circleup-payment-service:phase1224-sandbox`, `2c109c755133`, `PAYMENT_ALLOW_SANDBOX_SIMULATION=false`, allowlist empty, `PAYMENT_OUTBOX_ENABLED=true`, `PAYMENT_RECONCILIATION_ENABLED=true`, `PAYMENT_GRPC_ENABLED=true`, `RAZORPAY_*` empty; rollback `2f92be0cb1bb`).
  - Compose files synced (`docker-compose.override.yml` Auth tag `phase1224-payclient`, `compose.payment.yaml` tag `phase1224-sandbox` + outbox/reconciler `true` + sandbox `false`, `compose.expense.yaml` sandbox `false`).
- **Fixes & acceptance**: ISO-4217 currency fix (`"XYZ"` → `400 INVALID_CURRENCY`), `paymentHttp` timeout `12s → 30s`, full `mock_sandbox` E2E + Desktop/Android UI (`Sandbox Paid`, reload persistence matching API `status=confirmed`, forged card `Payment unavailable` w/ zero leak), disposable lifecycle `446652b4-...` (`409 PENDING_PAYMENTS_EXIST` → cancel → `DELETED v=3`, 4/4 delivered, `members=2`, dup/stale replays verified).
- **Cleanup & verification**: `PAYMENTS=false` on `06e5216c-...` (`ENABLED_PAYMENTS_COUNT=0`, `OTHER_GROUPS=8` untouched); `sandbox-simulate` → `403 SANDBOX_SIMULATION_DISABLED`; `POST/GET .../requests` → `403 FEATURE_DISABLED`; queues drained (`pay_outbox=23/0`, `pay_recon=3/0`, `exp_outbox=27/0`, `auth_del=33/0 non-del`); immutability `55000` (trigger) & `42501` (runtime role); **`137/137` runnable tests pass**, lint `0`, build `0`, Compose `0/0/0`, `diff_check=0`, `DIST_SECRET_HITS=0`, `LOG_SECRET_HITS=0`.
- **Limitations**: `mock_sandbox` only (`razorpay_test` not live-tested; production disabled); single-replica `/events`; Supavisor internal-hop `pg_stat_ssl=false`; `payment_app` read-only `SELECT` on `schema_migrations`. `HEAD=15e8a75` (no commits/pushes/merges; Excel workbook untouched; Phase 13 not started).

## Phase 12.2.3 Gate 4 Payment runtime deployment (2026-12-30 — COMPLETE)

`CU-71`–`CU-75` **Done** | `CU-76`–`CU-80` **Live Runtime Deployed (Pending Gate 5)** | `CU-09` **Done** | `CU-16` **None**.
- **Runtime DB**: `payment_app` `LOGIN` enabled privately (256-bit CSPRNG hex, `NOBYPASSRLS/NOSUPERUSER/NOCREATEDB/NOCREATEROLE`, `0` cross-schema/destructive grants; read-only `schema_migrations` noted). `PAYMENT_MOCK_WEBHOOK_SECRET` (256-bit CSPRNG) & `PAYMENT_PROVIDER=mock_sandbox`; `RAZORPAY_*` empty.
- **Containers (`12/12` running, `11/11` healthy + worker `running`, `restarts=0`, `8/8` unrelated preserved)**: Auth `03742ae5e8ce` (`e8ff6abd7f1f`, rb `4d7b297e6b83`), Group `544375dcd4f9` (`4a1099534bf3`, rb `30b9d4ccf5c1`, fixed `CIRCLEUP_CERT_DIR=group-tls`), Expense `d086a887979d` (`24ffb87de12b`, rb `45076f9ebf7d`), Payment `cfca3f65a514` (`2f92be0cb1bb`, `127.0.0.1:5007:5007`, internal `50057`). All 4 non-root `node`, `0` image/log/dist secrets.
- **Flags & verification**: All sandbox/worker/lifecycle/feature flags `false` (`0` payment rows, `exp_expenses=8`, `exp_settlements=4`, `exp_comp=0`). `10/10` HTTP/`ready` `200`, `4/4` unauth/bad-sig `401`, `32/32` live container TLS/authz probes (sandbox settlement rejected `code=7`), **`108/108`** tests + lint `0` + build `0` + Compose `0/0/0` + `diff_check=0`.
- **Gate 5 prerequisite**: Wire `src/proto/payment.proto` + Auth→Payment lifecycle client in `auth-user-service` before enabling `AUTH_LIFECYCLE_PAYMENT_ENABLED=true`. Stop before live sandbox acceptance.

## Phase 12.2.2 Gate 3 Payment security integration (2026-12-30 — COMPLETE)

`CU-71`–`CU-75` **Done** | `CU-76`–`CU-80` **DB + TLS/Keys Ready (Gates 2–3 Complete; Pending Gate 4)** | `CU-09` **Done** | `CU-16` **None**.
- **Signed `payment.crt` verified**: `OK` (`sslserver`, `DNS:payment-service`, `CN=payment-service`, `CA:FALSE`, `critical Digital Signature, Key Encipherment`, `serverAuth`, serial `7DAF4C4479874291ACE4B427A55F0AF4673F7A5F` vs Expense `...5E`, leaf FP `AA:E4:63:18:...`, valid `2026-12-30` → `2027-12-30`, active Root CA `EA:6E:76:49:...`, `key_eq_csr=true`, `key_eq_crt=true`, `csr_eq_crt=true`, user-only ACL on dir & `payment.key`).
- **Keys & invariants**: **`21/21` matched & unique** (**`16/16`** pre-existing unchanged, **`5/5`** Payment revalidated), `0` deprecated aliases, `payment_app` `NOLOGIN/NOBYPASSRLS`, `payment=false`, `auth_non_delivered=0`, `payment_requests=0`, `sandbox_sim=false`, `grpc=false`, `outbox=false`, `reconciler=false`, DB/Supabase/provider secrets empty.
- **Readiness**: **`72/72` passed**, Compose `0/0/0`, read-only cert mounts, `127.0.0.1:5007:5007` only (`50057` internal), `STATUS_SECRET_LIKE_COUNT=0`, **`11/11` containers unchanged (`restarts=0`)**. Rollback refs preserved: Auth `3c901d4dee4a` (`4d7b297e6b83`), Group `068fdd929b26` (`30b9d4ccf5c1`), Expense `7f7485d1ca8e` (`45076f9ebf7d`). Ready for Gate 4 approval.

## Phase 12.2.1 Gate 2 controlled database deployment (2026-12-30 — COMPLETE)

`CU-71`–`CU-75` **Done** | `CU-76`–`CU-80` **DB Schema Deployed (Pending Gates 3–5)** | `CU-09` **Done** | `CU-16` **None**.
- **Window & direct TLS 1.3**: `2026-12-30T15:01:00Z` → `2026-12-30T16:01:00Z` (completed **`2026-12-30T15:01:48.496Z`**). Direct IPv6 `2406:da14:311:1501:354b:3a34:5092:4860` (`TLSv1.3 / TLS_AES_256_GCM_SHA384`, `ssl=true`, `authorized=true`). Approved backup: `circleup-supabase-pre-payment-20261230T145203Z` (`726,503 B`, SHA-256 `13F9060D940C562A857BC7E2A363B7525C4281AFC127FD8FE82E610F13CC8C12`, user-only ACL, outside Git).
- **Transactions committed**:
  - `TX1_PAYMENT_001_003=COMMITTED`: `payment_app` (`NOLOGIN/NOBYPASSRLS/NOSUPERUSER/NOCREATEDB/NOCREATEROLE`), ledger `001`–`003`, `10/10` runtime tables forced RLS, `0` `DELETE` grants, `6/6` fns restricted to `payment_app`, `0` rows.
  - `TX2_EXPENSE_005=COMMITTED`: ledger `001`–`005`, `4/4` manual settlements preserved, `payment_refund_compensations` forced RLS (`0` rows), `5/5` fns restricted to `expense_app`.
  - `TX3_AUTH_006=COMMITTED`: `expense=true`, `group=true`, `location=false`, `messaging=true`, **`payment=false`**; `21` `DELIVERED` rows unchanged.
- **Baseline & runtime**: All 15 unrelated DB counts unchanged; **11/11** original container IDs unchanged (`restarts=0`); all **8** HTTP/`ready` probes `200`; `HEAD=15e8a75`. No runtime password, TLS certs, directional keys, container recreations, `PAYMENTS` flag, or transactions executed. Stop before Gate 3.

## Phase 12.2.1 Payment DB backup & Gate 2 preflight (2026-12-30)

`CU-71`–`CU-75` **Done** | `CU-76`–`CU-80` **Pending Gate 2 Approval**.
- Fresh direct IPv6 TLS 1.3 backup (`pg_stat_ssl = true`): **`circleup-supabase-pre-payment-20261230T145203Z`** (`726,503 B`, SHA-256 `13F9060D940C562A857BC7E2A363B7525C4281AFC127FD8FE82E610F13CC8C12`, user-only ACL, outside Git).
- Offline live-clone restore & Gate 2 sequence rehearsal: `appSchemaErrors=0` (`8` Vault-only), `19/19` parity, `PAYMENT_001_003_ATOMIC=OK`, `EXPENSE_005=OK` (`4/4` manual intact), `AUTH_006=OK` (`payment=false`), `AUTH_PRE_006_SNAPSHOT_RESTORE=OK`.
- Zero shared DB mutations, zero container recreations (`11/11` healthy, `restarts=0`), `HEAD=15e8a75`. Stop awaiting explicit DB-owner Gate 2 UTC migration window approval.

## Phase 12.1.1 Payment integration & reliability hardening (2026-12-30)

`CU-71`–`CU-75` **Done** | `CU-76`–`CU-80` **Local Ready (Pending Phase 12.2 Gates)** | `CU-09` **Done** | `CU-16` **None**. [Architecture & 5 Gates](PAYMENT_ARCHITECTURE.md#8-exact-phase-122-deployment-gates--rollback-strategy).
- Implemented `ConfirmVerifiedPaymentSettlement` + `RecordPaymentRefundCompensation` (`proto/expense.proto`, local Expense `005`, hard sandbox allowlist), durable Payment `003` reconciliation queue (`reconciliationWorker.js`, strict service-only `SELECT` RLS), Auth `006` (`payment=false`, lease fencing preserved), Auth/Group allowlists (pruned to **5 minimal directional keys**), and mirrored Expense `db.js` destroy-guard.
- Verified: Payment **`8/8`** (real TLS gRPC + PG17 E2E), Expense **`11/11`**, Auth **`28/28`**, Group **`56/56`**, Media **`8/8`**, Messaging offline **`11/11`** (`1` skip), Frontend **`20/20`**, lint **`0/0`**, build **`0`**, Compose **`0/0/0`**, `diff_check=0`, `0` secrets. All **`11/11`** containers untouched, `HEAD=15e8a75`. Stop before Phase 12.2 shared deployment.

## Phase 12.1 Payment microservice local implementation (2026-12-30)

`CU-71`–`CU-75` **Done** | `CU-76`–`CU-80` **Local Only (Pending Live Acceptance)** | `CU-09` **Done** | `CU-16` **None**. [Architecture](PAYMENT_ARCHITECTURE.md) | [API](PAYMENT_SERVICE_API.md) | [Sandbox](PAYMENT_SANDBOX_SETUP.md).
- Created `services/payment-service/` (`5007` REST / `50057` gRPC, free), migrations `001`–`002` (not applied to shared Supabase), `proto/payment.proto`, `compose.payment.yaml`, and Member App sandbox Payment UI/cards. `mock_sandbox` default; `razorpay_test` strictly blocks `rzp_live_` and documents merchant-checkout vs P2P UPI/Route limits.
- Verified: Payment **`7/7`** (incl. disposable PG17), Expense **`11/11`**, Auth **`28/28`**, Group **`56/56`**, Frontend **`20/20`**, lint **`0/0`**, build **`0`**, Compose **`0/0/0`**, `git diff --check` **`0`**, secret scan **`0`**. Zero shared migrations, zero container recreations (`11/11` untouched), zero live credentials/payments, zero commits (`15e8a75`). Phase 12.2 prerequisites documented in `PAYMENT_ARCHITECTURE.md` §8–9.

## Phase 11.1.6 Expense final reliability & frontend closure (2026-12-30)

`CU-71`–`CU-73` **Done** | `CU-74`–`CU-75` **PASS (recommend Done)** | `CU-09` **Done** | `CU-16` **None**. [Architecture & evidence](EXPENSE_ARCHITECTURE.md#10-phase-1116-final-reliability--frontend-closure-2026-12-30).
- Scoped `expense-service` redeploy (`7f7485d1ca8e`, `circleup-expense-service:phase1116-reliability`, rollback `phase111-expense-84df64ee365d`): `db.js` active-client error listener, bounded outbox backoff/jitter, single-CTE `countUserUnsettledGroups` (`5,130 ms` → `2,969 ms`). **11/11** containers `restarts=0`, all `6` REST + `/ready` `200`, `10` peer container IDs preserved.
- Frontend closure verified on Desktop & Android 15 Chrome (`Split expense` sidebar label, `#expense-receipt-input` upload/preview/remove, forged cross-group card renders `"Expense unavailable"` with zero leaks, temp Media cleaned `200`, `21 → 1` stale Android tabs closed).
- Regressions: Expense `11/11`, Auth `28/28`, Group `56/56`, Media `8/8`, Messaging offline `11/11` (`1` skip), Frontend `18/18`, lint `0/0`, build `0`, Compose `0/0`, `git diff --check` `0`, `0` real secrets. DB: `outbox delivered=22`, `auth_lc(expense) DELIVERED=3`, `media=12`, `objs=22`, `expenses=8`, `audit_logs=22`, `receipts_active=0`.
- Remaining future items: durable cross-replica `/events` distribution for Notification Service, `(user_id, group_id)` index on `expense_participants`, optional Auth `EXPENSE_SERVICE_DEADLINE_MS` tuning. Phase 12 not started.

## Phase 9.3.1 recovery & Android bidirectional WebRTC PASS (2026-12-30)

CU-09 **Done** | CU-16 **None**. [Full test report](LIVEKIT_TEST_REPORT.md#phase-931-permission-comparison-and-bidirectional-android-pass-2026-12-30).
- Active LiveKit (`4ae2e4f7b1be`, `.env.p93/runtime.yaml` mux: `192.168.225.1:17882/udp` + `17881/tcp` and loopback) achieved **simultaneous bidirectional encrypted audio + video** between Desktop Chrome and Android 15 emulator Chrome 124 over trusted `wss://localhost:17443` with **zero TURN, zero firewall changes, zero container recreations**:
  - `before_perm` (`RECORD_AUDIO: granted=false`): Android `wssTrusted=true`, `ice=connected`, `dtls=connected`, `audio=67,110 B`, `video=43` decoded frames (`androidUdpOutDelta=+82`, `livekitUdpInDelta=+4,790`).
  - `after_perm_gestured` (`RECORD_AUDIO: granted=true`, tap-unlocked synthetic `AudioContext` + `<canvas>`): Android inbound `47,047 B` / `61` frames, outbound `36,424 B` audio / `5,807 B` video; Desktop `selectedPair.bytesReceived=42,893`.
  - `bidir_clean_final` (`RECORD_AUDIO` restored `granted=false`): Desktop inbound **`95,951 B` audio / `8` decoded video frames** (`jitter=29ms`, `loss=0`), Android inbound **`107,165 B` audio / `69` decoded video frames** (`jitter=21ms`, `loss=0`, `androidUdpOutDelta=+815`, `livekitUdpInDelta=+5,728`), both `micToggled=true`/`camToggled=true`.
  - `desktop_regression` (Desktop↔Desktop): **PASS** (`5,473`/`5,384 B` audio, `14`/`10` video frames, `loss=0`).
- **Root cause note**: Android OS `RECORD_AUDIO` was **not** the blocker (worked at both `granted=false` and `granted=true` after clean Docker Desktop + emulator restart); synthetic WebAudio simply required a user tap gesture (`ac.resume()`). Temporary `RECORD_AUDIO` restored (`granted=false`, `Uid mode: ignore`). `.env.p93/desktop.yaml` remains preserved as rollback baseline.
- **Baseline & hygiene**: **10/10** running (`9/9` healthy; `messaging-service` `restarts=2` from host restart, now healthy `/ready` `200`, others `restarts=0`), `ALL_9_PRESERVED=True`, both Redis `NOAUTH`, `ACTIVE_ROOMS=0`, `open_calls=0`, `fixture_members=2`, secret scan `0` hits, `git diff --check` `0`. (Note pre-existing DB delta before Phase 9.3.1: `profiles=20`, `convs=4`, `msgs=7` — zero DB writes in this run.)
- **Pending**: Private manual login (`.env.test-fixtures` absent) for authenticated Owner A (Desktop) ↔ Member B (Android) CircleUp calling & authz E2E; automated deleted-user membership cleanup design. No physical phone or native APK tested.

## Phase 9.3.1 recovery

CU-09 Done | CU-16 None. [Desktop SDK transport recovered](LIVEKIT_TEST_REPORT.md#phase-931-desktop-recovery-and-android-isolation) with generated audio and video. Keep the local desktop override active. Android Chrome ICE failed before observable guest UDP transmission. Pending permission comparison, private fixture login and authenticated voice/video, role enforcement, leave/rejoin and recovery checks. No TURN or firewall changes approved.
## Phase 13.1 recovery checkpoint · 30 December 2026

Resume on feature/notification-service in CircleUp-Team at d17a3c8 with uncommitted local files preserved. CU-71 through CU-80 remain Done within Expense and mock-sandbox Payment scopes. CU-81 through CU-85 remain pending live acceptance.

The Notification service, proto, Auth proposal 007 and frontend changes are local. Leave lifecycle, workers, producers and provider delivery off. Do not apply migrations to shared databases or recreate any running containers. For isolated verification see [Phase 13.1](NOTIFICATION_ARCHITECTURE.md). Use disposable databases and public test fixtures only. Re-run Payment PostgreSQL tests from services/payment-service. No recovery action is required on the existing stack.

## Phase 13.1.1 local checkpoint

Resume only in CircleUp-Team on feature/notification-service. Keep new producer triggers, Auth 007 destination, lifecycle, owner checks and workers disabled until approved. All six source integrations are local. No shared migration was applied. Preserve uncommitted work and the 12 existing containers. CU-81 to CU-85 are pending live acceptance. See [gates and rollback](NOTIFICATION_ARCHITECTURE.md), [event and key matrix](NOTIFICATION_SERVICE_API.md) and [device key handling](NOTIFICATION_PROVIDER_SETUP.md).

## Phase 13.2.1 recovery hold, 2026-12-31

No fresh backup ID, manifest or restore result. Direct verified IPv6 worked for read-only preflight. Current project-owner confirmation for the private logical copy remains pending. No pooler used. Do not treat older archives or catalog hashes as this recovery point.

1. Recover the missing local Phase 13.1 files without overwriting ongoing work. After owner confirmation, review ops/backup.ps1 and ops/backup.mjs. Use an owner-only local directory under LOCALAPPDATA outside Git, OneDrive and Docker contexts. Require direct verify-full, database-side TLS and read-only snapshot. Stop for separate pooler approval if direct verification fails.
2. Capture custom dump, schema, password-free role attributes and memberships, inventories, ledgers and aggregate counts. Include grant options and role settings needed for fidelity. Validate every SHA-256 digest and record the manifest digest independently. Protect even schema files as sensitive. Logical dumps exclude storage object bytes, role passwords, provider infrastructure, external secrets, WAL and PITR. Managed ownership, extensions, Vault, Auth configuration and provider privileges require separate recovery procedures.
3. Restore offline into isolated PostgreSQL 17 with outbound delivery disabled. Validate client/archive compatibility, provision disposable role equivalents, inspect extensions and restore logs, reconcile every discrepancy and compare preflight catalogs, ledgers and record digests. Never point workers at restored personal data. Use synthetic recipients for behavioral tests. Run the architecture rehearsal matrix before signing off. No complete-schema or recoverability claim.
4. Before any approved change record exact 12 container IDs, image digests, restart counts, health, DNS, configuration references and rollback digests. Abort if baseline is incomplete. On regression stop new intake, disable new triggers and Auth destination, pause only new workers after leases settle, restore approved prior image/configuration and retain queues. Existing financial and lifecycle dispatchers stay intact. No Redis operations.
5. Producer rollback.sql is scoped by owner search_path and retains queue data. Review residual role privileges, queue functions and optional projection before use. Do not run 004 down on populated matches or 003 down on sealed devices. They drop data. Prefer forward repair. Database recovery, historical replay and destructive reversal each require explicit approval.
