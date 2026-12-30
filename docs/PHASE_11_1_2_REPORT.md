# Phase 11.1.2 — Gate 2 Controlled Database Deployment Report

**Gate 2 complete on shared Supabase (`mrvfopnureooienbeumr`) — 2026-12-30 — `CircleUp-Team` / `develop`**

CU-09 **Done** | CU-16 **None** | CU-90 **Done** | CU-91 **Done** | CU-92 **Partial** | CU-71 through CU-75 **Pending live deployment (DB schema deployed; runtime/Gate 3 pending)**.

## 1. Approved Window & Transport

- **Approved duration**: 60 minutes from DB-owner confirmation
- **Start UTC**: `2026-12-30T10:34:04.0045894Z`
- **End UTC**: `2026-12-30T11:34:04.0045894Z`
- **Transport used**: CA-verified Supavisor Session Pooler (`aws-0-ap-northeast-1.pooler.supabase.com:5432`, IPv4 `35.79.125.133`), client→pooler `TLSv1.3` (`TLS_AES_256_GCM_SHA384`), `authorized: true`, CA SHA-256 `700723581420DD1AC98FD7E9AC529F0EF210EADCAF87FC868A3AD7D114C2F3B7`. Direct IPv6 (`db.mrvfopnureooienbeumr.supabase.co:5432`, `2406:da14:311:1501:354b:3a34:5092:4860`) returned `ENETUNREACH` on this host (Tailscale ULA only, no global `::/0` route). Internal pooler→DB hop reported `pg_stat_ssl: false` (explicitly acknowledged).
- **Backup reference**: `circleup-supabase-pre-expense-20261230T073902Z` (`2026-12-30T07:40:18Z`, `661,990` B, PG `17.12` custom gzip dump, user-only ACL, outside Git/Docker contexts, SHA-256 `43F8588378248335B5C02278B771A4446B98330FE85795BA20D131212D18C0FB`). Rehearsed in isolated `postgres:17-alpine` (`--network none`): `pg_restore --list` exit `0` (`1,004` lines matched), `pg_restore` exit `1` with `8` ignored errors solely from managed-only `supabase_vault` (`0` application-schema errors), exact live-vs-restored parity.
- **Pre-005 live snapshot** (same restricted backup folder, outside Git): `pre-auth-005-snapshot.sql` (`7,976` B, SHA-256 `D8004EDBD95A4371B2C3FF7DF86A04326B503A019978BF2983170CBE67553DF7`), `pre-auth-005-metadata.json` (`9,331` B, SHA-256 `7CB4E82409AFD2032CBD6D70B9D781F9670521AD87B57D9ABD815BC98220C124`).
- **Known logical backup exclusions**: role password hashes (`--no-role-passwords`), Storage object binaries (`circle-up` bucket contents for `22` objects), Vault root key, Auth/OAuth provider secrets and settings, PostgREST/Supavisor configs, and Edge Functions.

## 2. Executed Migrations (All Within Window)

### A. Expense Migrations `001`–`003` (Single Atomic Transaction)
- **Window**: `2026-12-30T10:34:24.713Z` → `2026-12-30T10:34:25.569Z` (`lock_timeout = '5s'`, `statement_timeout = '60s'`)
- **Checksums applied**:
  - `001_create_expense_tables.up.sql`: `0A7279A2A193F29B16062CFAD4306004270AA30E71958757C24F3BDAB0B2D24E`
  - `002_expense_rls_and_transactions.up.sql`: `1A4EF825B78CAE25C46FAD8E1FED8574B5F8184C854641CD1779E1B30123EF41`
  - `003_expense_outbox_and_receipt_events.up.sql`: `055F13089B48CB0F2A6FA331CE4DDE71A42227003BADDD515641C9D316B51BE5`
- **Verified**:
  - `expense_service.schema_migrations`: `3` rows (`001_create_expense_tables`, `002_expense_rls_and_transactions`, `003_expense_outbox_and_receipt_events`).
  - `expense_app` role: `rolcanlogin = false`, `rolbypassrls = false`, `rolsuper = false`, `rolcreatedb = false`, `rolcreaterole = false`.
  - Forced RLS (`relrowsecurity = true`, `relforcerowsecurity = true`) on all `8` tenant/lifecycle tables (`expenses`, `expense_participants`, `expense_settlements`, `expense_receipts`, `expense_audit_logs`, `expense_event_outbox`, `account_lifecycle_state`, `account_lifecycle_events`). `schema_migrations` has RLS disabled (`SELECT`-only to `expense_app`).
  - `10` policies active, including `RESTRICTIVE` `expense_dispatch_only` on `expense_event_outbox` (`UPDATE`, `expense_app`).
  - `3` triggers enabled (`tgenabled = 'O'`): `trg_expense_audit_logs_immutable`, deferred `trg_expenses_verify_split`, deferred `trg_expense_participants_verify_split`.
  - `36` CHECK constraints verified (incl. `expense_receipt_removal_pair`, `expense_audit_logs_action_check`, `expense_event_outbox_event_type_check`, `expenses_void_consistency`, `settlements_status_consistency`).
  - Column-level grants verified: `expense_event_outbox` (`INSERT`: `event_type,group_id,payload`; `UPDATE`: `attempts,delivered_at,last_error,lease_expires_at,lease_token,next_attempt_at,status`) and `expense_receipts` (`UPDATE`: `removed_at,removed_by`).
  - Non-app exposure: `anon`, `authenticated`, `service_role` all have `USAGE = false` on `expense_service` and `SELECT = false` on `expense_service.expenses`.
  - Row counts: `0` rows in all `8` business/lifecycle tables, `3` in `schema_migrations`.
  - Minor defense-in-depth note: the 5 functions in `expense_service` retain PostgreSQL's default `PUBLIC` `EXECUTE` ACL (`=X/postgres`). Tables remain completely inaccessible to `anon`/`authenticated`/`service_role`. Optional future hardening: `REVOKE EXECUTE ... FROM PUBLIC;` inside a separately approved migration pass.

### B. Auth Migration `005` (Separate Transaction)
- **Window**: `2026-12-30T10:34:45.292Z` → `2026-12-30T10:34:45.441Z` (`lock_timeout = '5s'`)
- **Checksum applied**: `005_proposed_expense_lifecycle_destination.sql` (`8670A246F853057443D80E1FC67E57DFEE15FE6F10F0FA5AF504934979B16C90`)
- **Verified**:
  - `public.account_lifecycle_destinations`: `group = true`, `messaging = true`, `location = false`, `expense = false`.
  - Both `CHECK` constraints (`account_lifecycle_destinations_destination_check`, `account_lifecycle_deliveries_destination_check`) allow `ARRAY['group','messaging','location','expense']`.
  - All 3 RPCs (`claim_account_lifecycle_deliveries`, `mark_account_lifecycle_delivery_succeeded`, `mark_account_lifecycle_delivery_failed`) include `'expense'`, retain ACL `{postgres=X/postgres,service_role=X/postgres}`, and `mark_*` enforce `lease_token = p_lease_token AND leased_until > now()`.
  - Deployed `circleup-team-auth-user-service-1` (`/app/src/services/lifecycleOutbox.js`, `Dec 29 15:04`) verified compatible (reads and passes `row.lease_token ?? null`; ignores boolean return value only for its in-memory `delivered` counter, safe on DB side).

## 3. Post-Migration Invariants & Runtime Health

- **Unrelated DB invariants unchanged**: `auth.users = 22`, `public.profiles = 22`, `outbox_total = 6` (`pending = 0`, `failed = 0`), `deliveries_total = 12` (`deliveries_expense = 0`), `groups = 8`, `group_members = 12`, `group_invitations = 21`, `call_sessions = 9`, `location_cleanup_outbox = 11`, `live_locations = 5`, `location_pins = 2`, `conversations = 7`, `messages = 11`, `messaging_service.schema_migrations = 4`, `public.media = 12`, `storage.objects = 22`, all 4 `public.profiles` triggers intact, RLS tables unchanged (`group = 13`, `location = 2`, `messaging = 7`, `public = 8`).
- **Pre-existing observation for Gate 5**: `group_service.group_features` (`8` rows) currently has `0` rows matching `%EXPENSE%` (columns: `group_id`, `feature`, `enabled`).
- **All 10 original containers unchanged** (`restarts = 0`, exact container & image IDs preserved):
  - `circleup-team-auth-user-service-1` (`dac158fb23f3`), `group-service-1` (`b77b32d49c91`), `location-service-1` (`8daf2b94b98e`), `media-service-1` (`2dcfe2a47111`), `messaging-service-1` (`6500ff9d569b`), `location-cleanup-worker-1` (`0c1605c8a9ed`, `health=none`), `livekit-1` (`4ae2e4f7b1be`), `livekit-redis-1` (`44cd5b06ce7b`), `livekit-wss-1` (`f83a9681ec67`), `messaging-redis-1` (`817669243f2e`).
- **All 5 microservice REST endpoints `HTTP 200`**: Auth `/api/auth/test` (`200`; `/health` is `404` by design), Group `/health` (`200`), Location `/health` (`200`), Media `/health` (`200`), Messaging `/health` (`200`) & `/ready` (`200`, `database: UP`, `redis: UP`).

## 4. Not Performed (Preserved Restrictions)

No `expense_app` runtime login password generated, no Gate 3 TLS certificate signing or directional key generation, no container rebuilds/recreations, no `EXPENSE_SPLITTING` enablement, no `expense` lifecycle delivery enablement, no fixture writes or real-money transactions, no Git commits/pushes/merges, no OneDrive workbook overwrite.

## 5. Prerequisites for Gate 3 (Security & CA Owners)

1. Authorize issuing the private Expense server key & certificate (`DNS:expense-service`, `serverAuth` EKU) signed by the existing CircleUp Root CA (`circleup-ca.pem` / manual passphrase signing if required).
2. Provision **5 independent, CSPRNG 64-character hexadecimal directional keys** (never reused across directions):
   - `EXPENSE_TO_AUTH_GRPC_KEY`
   - `EXPENSE_TO_GROUP_GRPC_KEY`
   - `EXPENSE_TO_MEDIA_GRPC_KEY`
   - `AUTH_TO_EXPENSE_GRPC_KEY`
   - `GROUP_TO_EXPENSE_GRPC_KEY`
3. Approve private distribution into ignored service `.env` files, read-only TLS cert mounts, key rotation ownership, and CA/SAN verification (no secret output in chat/logs/Git).
4. Separately under Gate 4: approve provisioning the private `expense_app` login password (`ALTER ROLE expense_app WITH LOGIN PASSWORD ...`), populating `services/expense-service/.env` (`EXPENSE_DATABASE_URL`), building/deploying `expense-service` (`compose.expense.yaml`) and peer gRPC allowlist updates, and verifying readiness + negative authorization checks before Gate 5 live fixture tests.
