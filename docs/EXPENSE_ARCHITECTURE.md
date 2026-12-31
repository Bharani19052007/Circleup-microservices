# CircleUp — Expense Management Architecture (Phase 11.1.1, `CU-71`–`CU-75`)

Last updated: 2026-12-30 (Phase 11.1.6 complete — `db.js` active-client fix, outbox backoff/jitter, CTE optimization, `expense-service` redeployed, frontend receipt/chat-card/forged-card closure verified; `CU-71`–`CU-75` **PASS** / recommended **Done**)

---

## 1. Service Ownership & Port Assignment

| Service | REST Port | Internal gRPC Port | Schema |
| --- | --- | --- | --- |
| `location-service` | `5000` | `50053` | `location_service` |
| `auth-user-service` | `5001` | `50051` | `public` |
| `group-service` | `3002` | `50052` | `group_service` |
| `media-service` | `5004` | `50054` | `media_service` |
| `messaging-service` | `5005` | **`50055`** *(existing)* | `messaging_service` |
| **`expense-service`** | **`5006`** | **`50056`** | **`expense_service`** |

> **Port conflict resolved:** `50055` is already bound by `messaging-service`'s internal `NotifyAccountLifecycle` gRPC server in `docker-compose.override.yml`. Expense Service therefore uses internal gRPC port **`50056`** and REST port **`5006`** (localhost-only `127.0.0.1:5006:5006` in development).

---

## 2. Layered Architecture (`services/expense-service/`)

Follows the repository's `controller → service → repository → database` layout:

- `src/app.js` / `src/server.js` — Express 5, Helmet, fail-closed CORS, sanitized `x-request-id`, `dns.setDefaultResultOrder("ipv4first")`, `/health`, `/ready`, graceful shutdown.
- `src/routes/expense.routes.js` — JWT auth (`authenticate`) + write rate limiter + route ordering (`/groups/:groupId/...` before `/:expenseId`).
- `src/controllers/expense.controller.js` — strict request body validation, uniform `{ success, data, message, code }` envelopes.
- `src/services/splitEngine.js` — BigInt exact minor-unit splitting (`equal`, `exact`, `percentage` via string-parsed basis points + Hamilton largest remainder, `shares`), deterministic lexicographic UUID tie-breaking.
- `src/services/balanceEngine.js` — per-currency ledger (`paid`, `owed`, `settledOut`, `settledIn`, `pendingOut`, `pendingIn`, `net`), conservation invariant (`sum(net) === 0`), greedy min-cash-flow simplification.
- `src/services/expense.service.js` — orchestrates Auth/Group/Media authorization, transactional idempotency, advisory locks (`pg_advisory_xact_lock`) preventing concurrent over-settlement, optimistic concurrency (`version`), soft-void, audit logs, transactional outbox, and monotonic account lifecycle handling.
- `src/repositories/expense.repository.js` — parameterized SQL executed strictly inside `withGroupTransaction` or `withServiceTransaction`.
- `src/config/db.js` — `pg.Pool` with `pool.on("error", ...)`, TLS verification (`rejectUnauthorized: true`), bounded timeouts, and transaction-local RLS GUC scoping (`app.current_group_id`, `app.current_user_id`, `app.service_scope`).
- `src/grpc/` — outbound clients (`auth.client.js`, `group.client.js`, `media.client.js`) and TLS server (`expense.server.js`) using `proto/expense.proto`.

---

## 3. Database Design (`expense_service` schema)

Migrations (rehearsed on disposable `postgres:17-alpine`, **NOT applied to shared Supabase**):
- `migrations/001_create_expense_tables.{up,down}.sql`
- `migrations/002_expense_rls_and_transactions.{up,down}.sql`
- `migrations/003_expense_outbox_and_receipt_events.{up,down}.sql` adds paired receipt removal fields, event types, column grants and a service-only dispatch update policy. Its downgrade refuses to discard removals.

Tables:
1. `expenses` — integer `amount_minor BIGINT > 0`, `currency CHAR(3)`, `split_method`, `status` (`active`|`voided`), optimistic `version`, `client_expense_id` idempotency unique key, `UNIQUE (id, group_id)` composite key.
2. `expense_participants` — `share_minor BIGINT >= 0`, `percentage_bps`, `share_weight`, composite FK `(expense_id, group_id)` preventing cross-group mismatches.
3. `expense_settlements` — manual methods only (`manual`, `cash`, `upi_manual`, `bank_transfer_manual`; **no real-money payment gateway**), `pending → confirmed | cancelled`, `client_settlement_id` idempotency, `from_user_id <> to_user_id`.
4. `expense_receipts` — references Media Service `media_id`, composite FK `(expense_id, group_id)`, `UNIQUE (expense_id, media_id)`.
5. `expense_audit_logs` — append-only immutable history (trigger blocks `UPDATE`/`DELETE` with SQLSTATE `55000`).
6. `expense_event_outbox` — transactional event queue for future notification/worker consumers.
7. `account_lifecycle_state` / `account_lifecycle_events` — monotonic `account_version` tracking for `NotifyAccountLifecycle` without deleting financial history.

Key invariants:
- `DEFERRABLE INITIALLY DEFERRED` constraint trigger guarantees every `active` expense commits with `>= 1` included participant and `SUM(share_minor) === amount_minor`.
- No cross-schema `ON DELETE CASCADE` FKs to `auth.users` or `group_members`: financial history survives membership removal and account deletion.
- Least-privilege `expense_app` role (`NOLOGIN NOBYPASSRLS`, no `DELETE` grant on `expenses`, `expense_settlements`, `expense_receipts`, `expense_audit_logs`, or `expense_event_outbox`).

---

## 4. gRPC Contracts & Directional Credentials (Gate 3 Provisioned — Gate 4 Runtime Pending)

Canonical proto: `proto/expense.proto` (mirrored identically at `services/expense-service/src/proto/expense.proto`).

| Direction | Env Key (Provisioned Gate 3 — 64-hex CSPRNG, matched & unique) | SHA-256 Group | Allowed RPCs |
| --- | --- | --- | --- |
| `expense-service → auth-user-service:50051` | `EXPENSE_TO_AUTH_GRPC_KEY` | `c8efb9d1` | `CheckUserStatus` |
| `expense-service → group-service:50052` | `EXPENSE_TO_GROUP_GRPC_KEY` | `1e5516c8` | `CheckMembership`, `CheckFeatureEnabled`, `CheckGroupMemberships` |
| `expense-service → media-service:50054` | `EXPENSE_TO_MEDIA_GRPC_KEY` | `7b4b9f76` | `GetGroupMedia` |
| `auth-user-service → expense-service:50056` | `AUTH_TO_EXPENSE_GRPC_KEY` | `fe08ff12` | `NotifyAccountLifecycle`, `CheckUserHasUnsettledBalance` |
| `group-service → expense-service:50056` | `GROUP_TO_EXPENSE_GRPC_KEY` | `681f1627` | `GetGroupExpenseSummary`, `CheckUserHasUnsettledBalance` |

All channels enforce one-way TLS against active Root CA `CN=CircleUp Development Root CA` (`EA:6E:76:49:32:93:74:8E:4B:D7:76:04:D6:96:BA:C5:C3:7B:ED:75:80:7C:2B:8F:82:83:A3:93:17:A0:F9:CF`), matching DNS SANs, and **15/15** distinct matched 64-hex directional keys across all services.

---

## 5. Messaging Chat Cards & Frontend Integration (`CU-75`)

- Structured expense/settlement cards encode inside standard `type: 'text'` messages (`[[CU_EXPENSE:{...}]]`), strictly parsed by `parseExpenseCardMessage()` in `frontend/member-app/src/features/expenses/utils/splitMath.js`. This reuses existing Messaging persistence, RLS, receipts, Redis distribution, and Socket.IO broadcasts with **zero** schema change to `messaging_service`.
- Cards carry only kind, group UUID and entity UUID. Ignore legacy metadata. Verify the open group before asking Expense for a minimal, membership-authorized projection. Show loading, access denied or unavailable on failures.
- Authenticated long polling refreshes React Query on an opaque server revision. Chat text cannot trigger ledger invalidation. A fresh subscription reconciles the group on reconnect.
- Zero hardcoded demo data: when `expense-service` is offline, the Expenses drawer displays an honest offline state with a Retry button.

---

## 6. Authorization and event delivery

Expense checks the actor and EXPENSE_SPLITTING for group operations. Group authenticates the directional key and verified user JWT. The batch RPC requires the same actor in user_id, checks membership before peer lookup, and scopes all 1?100 input IDs to one group. Expense rejects a missing or negative result. Removing a member deletes the Group membership row. CheckMembership remains self-only.

Expense transactions append audit and outbox rows together. The dispatcher claims up to 25 rows using SKIP LOCKED and 30-second leases. Completion requires the live lease token. Failed publications retry after exponential delays capped at 300 seconds and become failed on the eighth unsuccessful attempt. Inspect failed rows before replay. Local publication suppresses the most recent 10,000 IDs and sends no financial payload. A process restart changes the initial revision. This is a single-instance channel. A future external consumer must deduplicate by event ID and keep independent delivery state for fan-out.

Auth 005 extends the destination checks and per-destination claim and mark functions from 003. Both mark paths require a matching unexpired token. Existing workers must pass their tokens. Registration defaults off and replay preserves configuration. Enablement requires both a database destination and AUTH_LIFECYCLE_EXPENSE_ENABLED with the Auth outbox running. The receiver serializes per user, ignores duplicates and stale versions, and retains all financial history after deletion.

## 7. Approval boundaries

See the [Gate 1 report and proposed Gates 2?5](PHASE_11_1_1_REPORT.md). Payment gateways and a Notification Service remain outside this phase.

## 9. Phase 11.1.5 Gate 5 Live Acceptance Summary (2026-12-30)

- **Approval A (`004` DB hardening)**: Applied `004_proposed_revoke_public_fn_execute.sql`; all 5 `expense_service` functions now have ACL `{postgres=X/postgres,expense_app=X/postgres}` (`anon`/`authenticated`/`service_role` `EXECUTE = false`, `expense_app = true`). Ledger: `001`–`004`.
- **Approval B (isolated synthetic group `06e5216c-86a2-40b8-b12b-8e8c68d0ff6a`)**: Pre-existing `398a0d95-...` (`CircleUp Best Friends`) and `b2bca04b-...` untouched (`2` members each). Verified pre-flag `403 FEATURE_DISABLED`, non-member `403`, forged JWT `401`, all 4 split modes (`equal` INR 1,000 → `33333/33333/33334`, `exact`, `percentage`, `shares` in USD 100), invalid inputs `400`, idempotency `200`, optimistic `409`, soft-void, exact multi-currency conservation (`inrSum=0`, `usdSum=0`), partial/full manual settlements, creditor-only confirm `403`, confirmed immutability `409`, concurrent over-settlement `[201, 409 EXCESSIVE_SETTLEMENT]`, Media receipt upload/download (`bytesMatch=true`)/attach/dup `409`/cross-group `404`/unlink `200`/repeat `404`/cleanup `200`, authoritative card `200` / cross-group `403` / malformed `400`, `18/18` live outbox `delivered`, `18` immutable audit logs (`DELETE` blocked `55000`).
- **Approval D (Desktop Chrome Owner A + Android 15 Chrome 124 Member B)**: `11/11` UI checks passed (`adb reverse` incl. `5006`), Expenses drawer & INR/USD balances, modal create (`Gate5 UI Split` `₹150.00`), real-time cross-user update without reload, authoritative chat card, `412px` zero horizontal overflow, reload persistence. Fixed `"Loading expense?"` → `"Loading expense…"` locally in `ExpenseChatCard.jsx`.
- **Approval C (controlled lifecycle activation)**: Preserved Auth rollback `circleup-rollback/auth-user-service:phase111-expense-4d7b297e6b83`; recreated only Auth (`3c901d4dee4a`, `AUTH_LIFECYCLE_EXPENSE_ENABLED=true`), then enabled DB `expense=true`. Tested disposable non-admin account `7a1db7d2-...`: unsettled balance detected by Auth & Group (`has_unsettled=true`, `1`), `v1 SUSPENDED` delivered to Group/Messaging/Expense (`403 ACCOUNT_INACTIVE`), `v2 ACTIVE` delivered, duplicate & stale replays ignored, settled INR `23336` + USD `2500` (`has_unsettled=false`), `v3 DELETED` delivered, membership auto-cleaned (`0`), financial history preserved identically (`6/18/4/18`), deleted user rejected as participant (`400 INVALID_PARTICIPANT`).
- **Defects & open items**:
  1. Active checked-out `pg` `Client` lacked an `'error'` listener, causing `7` restarts of `expense-service` during laptop sleep (`Connection terminated unexpectedly`). Fixed locally in `services/expense-service/src/config/db.js` (unit-tested `broken=true`, `listeners=0`); **pending separate approval to rebuild/redeploy `expense-service`**.
  2. Remote Tokyo `CheckUserHasUnsettledBalance` cold latency observed at `5.13s` vs Auth's default `5s` deadline; recommend optimizing query or raising deadline.
  3. Cosmetic sidebar preview displays raw `[[CU_EXPENSE:{...}]]` text.
  4. Modal UI receipt `<input type="file">` (vs chat composer input) and live forged-card chat message rendering remain to exercise in UI (API layer verified 100%).
  5. Real-time `/events` invalidation remains single-instance (in-memory `EventEmitter`).
- **Tracker recommendation**: `CU-71` **Done** | `CU-72` **Done** | `CU-73` **Done** | `CU-74` **Partial** (until `db.js` redeploy) | `CU-75` **Partial** (until modal receipt UI + snippet polish + forged-card UI message). Do not begin Phase 12 until resolved/approved.

## 8. Gate 2 & Gate 3 Status (2026-12-30 — COMPLETE)

- **Gate 2 (COMPLETE)**: See [PHASE_11_1_2_REPORT.md](PHASE_11_1_2_REPORT.md). Expense `001`–`003` applied atomically (`expense_app` `NOLOGIN`/`NOBYPASSRLS`, forced RLS on 8 tables, 10 policies, 3 triggers, 36 CHECKs, column grants, `0` external exposure) and Auth `005` applied separately (`group=true`, `messaging=true`, `location=false`, `expense=false`). Backup: `circleup-supabase-pre-expense-20261230T073902Z`; pre-005 Auth snapshot saved outside Git.
- **Gate 3 (COMPLETE)**:
  - **Signed leaf cert**: `%LOCALAPPDATA%\CircleUp\expense-integration-tls\expense.crt` (RSA-3072, `CN=expense-service`, `SAN=DNS:expense-service`, `CA:FALSE`, `critical Digital Signature, Key Encipherment`, `serverAuth`, serial `7DAF4C4479874291ACE4B427A55F0AF4673F7A5E`, valid `2026-12-30` → `2027-12-30`, SHA-256 `AF:A1:67:48:...`, verified `OK` against active CA `EA:6E:76:49:...`, `KEY_EQ_CSR=True`, `KEY_EQ_CRT=True`, user-only ACL).
  - **15/15 directional keys**: 5 new Expense keys generated via CSPRNG and distributed privately to gitignored `.env` files; 10 pre-existing keys unchanged; all 15 distinct and matched.
  - **Hardening proposal (not applied)**: `services/expense-service/migrations/004_proposed_revoke_public_fn_execute.sql` (`REVOKE EXECUTE ... FROM PUBLIC, anon, authenticated, service_role` on the 5 `expense_service` helper/trigger functions).
  - **Docker/Compose hygiene**: Default + override and `compose.expense.yaml` pass `config --quiet` (`read_only: true` mounts for `/app/certs/circleup-ca.pem` and `/app/expense-certs`). Stale unmounted repo copies (`services/{auth-user,media}-service/certs/circleup-ca.pem`, `E7:1A:4B:29:...`) must NOT be mounted. Root `.dockerignore` is absent (`services/group-service/Dockerfile` builds from repo root with explicit `COPY`s); recommended for Gate 4.
  - **Loopback TLS/authz tests**: **59/59 passed** (Auth `8/8` with ephemeral temp certs, Expense `1/1`, Group keys `5/5` + contract `40/40`, Media `3/3` incl. `GetGroupMedia` allow / `DeleteGroupMedia` deny — 0 failed, 0 skipped).
- **Gate 4 (COMPLETE — 2026-12-30)**:
  - **Runtime DB login**: `expense_app` provisioned privately with 256-bit CSPRNG password (`LOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, `NOCREATEDB`, `NOCREATEROLE`). `EXPENSE_DATABASE_URL` configured in gitignored `services/expense-service/.env` (`EXPENSE_DB_SSL=true`, Supabase CA mounted read-only at `/app/certs/supabase-root-ca.crt`). Verified `TLSv1.3` (`authorized: true`), `migs_visible=3`, `expenses_rls_no_guc=0`, zero access to `public.profiles`, `group_service`, `messaging_service`, `location_service`, `auth`, or `DELETE`/`UPDATE` on audit/receipts/expenses.
  - **Hardening proposal `004_proposed_revoke_public_fn_execute.sql`**: Rehearsed on disposable PG17 (`BEFORE=true,true` → `AFTER=false,false,false,true,true`, `REPLAY_EXIT=0`); **not** yet applied to shared Supabase (awaiting explicit DB-owner sign-off).
  - **Docker hygiene**: Added root `.dockerignore` (`group-service` build context dropped to `43.33kB`). All 4 candidate images run as `user=node` with `0` embedded `.env`/key/cert files. Fixed `compose.expense.yaml` external network name (`circleup-network`). Added `VITE_EXPENSE_API_URL` to `frontend/member-app/.env.example` (matches `http.js` fallback; frontend build exit `0`, `0` real secrets in `dist/`).
  - **Deployed images & containers** (sequential `--no-deps`, `11/11` running, `restarts=0`, `7` unrelated containers unchanged):
    - `circleup-team-auth-user-service-1`: `1c6f28f66f26` (`circleup-auth-service:phase111-expense`, `4d7b297e6b83`) | rollback `circleup-rollback/auth-user-service:phase102-oauth-245c4d89a0d8` (`245c4d89a0d8`)
    - `circleup-team-group-service-1`: `068fdd929b26` (`circleup-group-service:phase111-expense`, `30b9d4ccf5c1`) | rollback `circleup-rollback/group-service:phase941-cleanup-4b3ba067631a` (`4b3ba067631a`)
    - `circleup-team-media-service-1`: `cdf4fe6ec1b3` (`circleup-media-service:phase111-expense`, `8b7908659a00`) | rollback `circleup-rollback/media-service:1.0.0-64a4d70b95a2` (`64a4d70b95a2`)
    - `circleup-expense-expense-service-1`: `1811cc2e95be` (`circleup-expense-service:phase111-expense`, `84df64ee365d`, `127.0.0.1:5006->5006`, gRPC `50056` internal, `EXPENSE_GRPC_ENABLED=true`)
  - **Runtime acceptance**: All 6 REST services `200` (Expense `/health` & `/ready` `200`, `database: UP`; unauth Expense `401`); **23/23** live inter-container gRPC TLS/authz/negative probes passed across all 5 new paths (`GetUserDetails`, `CheckGroupExists`, `DeleteGroupMedia`, `GetGroupExpenseSummary` from Auth, and `NotifyAccountLifecycle` from Group all denied `PERMISSION_DENIED`; missing/malformed/wrong keys `UNAUTHENTICATED`; `CheckGroupMemberships` enforces JWT; `EXPENSE_OUTBOX_DRAIN_OK: 0`); `AUTH_LIFECYCLE_EXPENSE_ENABLED=false`; `public.account_lifecycle_destinations.expense=false`; `0` privileged env keys/logs in Expense; all `8` Expense business tables have `0` rows; unrelated DB counts unchanged.
  - **Corrected Gate 2/3 observation**: `group_service.group_features` (`8` rows total) contains **`1` pre-existing** row `{ feature: "EXPENSE_SPLITTING", enabled: true }` (no feature flag rows were created or modified in Gate 4).
- **Gate 5 Prerequisites**:
  1. Explicit DB-owner approval if applying `004_proposed_revoke_public_fn_execute.sql`.
  2. QA/data/service-owner approval for named synthetic accounts/group fixtures, live expense/settlement/receipt/chat-card/concurrency/history tests, and cleanup boundaries.
  3. Explicit approval to enable `public.account_lifecycle_destinations.expense=true` and `AUTH_LIFECYCLE_EXPENSE_ENABLED=true` together on synthetic lifecycle tests.
  - **Rollback**: Stop/remove `circleup-expense-expense-service-1`; revert Auth/Group/Media to saved rollback tags above; keep `expense_service` schema intact (no automatic destructive SQL).

---

## 10. Phase 11.1.6 Final Reliability & Frontend Closure (2026-12-30)

### 10.1 Reliability & Performance Fixes (Deployed)
- **Active-client PG error handling** ([db.js](../services/expense-service/src/config/db.js)): Attached a temporary `'error'` listener to every checked-out `pg` `Client` in both `withGroupTransaction` and `withServiceTransaction`, marking `broken = true` for `client.release(true)` and detaching in `finally` (`listenerCount('error') === 0`). Verified via unit mock and live `pg_terminate_backend(pid)` on disposable `postgres:17-alpine` (`uncaughtException = 0`, SQLSTATE `57P01`, zero partial rows, pool recovered).
- **Outbox polling backoff & jitter** ([outboxDispatcher.js](../services/expense-service/src/services/outboxDispatcher.js)): Added exported `computePollDelayMs` with bounded exponential backoff and ±20% jitter (idle `1s` → `10s` max, error `2s` → `30s` max, reset to `1s` on work) while preserving `FOR UPDATE SKIP LOCKED` and `lease_token` fencing. Verified retry → recovery → zero duplicates on disposable PG17 (`attempts = 2`, `seen.length = 1`).
- **`CheckUserHasUnsettledBalance` CTE optimization** ([expense.repository.js](../services/expense-service/src/repositories/expense.repository.js)): Replaced `1 + 3N` serial queries with single-round-trip CTE `countUserUnsettledGroups(client, userId, groupId = null)`. Live Auth → Expense latency dropped from **`5,130 ms` → `2,969 ms`** (**42% faster**, inside Auth's `5,000 ms` default deadline).
- **Future approved DB/peer recommendations (not applied in Phase 11.1.6)**:
  - Add index `(user_id, group_id)` on `expense_service.expense_participants` (currently only `(group_id, user_id)`, `(expense_id)`, and unique `(expense_id, user_id)` exist).
  - Consider tuning `EXPENSE_SERVICE_DEADLINE_MS` above Auth's default `5,000 ms` if remote cold latency spikes; requires separate `auth-user-service` rebuild/recreation approval (not performed here).

### 10.2 Scoped Deployment (`expense-service` Only)
- Rollback tag preserved: `circleup-rollback/expense-service:phase111-expense-84df64ee365d`.
- Deployed `circleup-expense-service:phase1116-reliability` (`45076f9ebf7d`, non-root `node`, zero embedded secrets/env/certs) → container **`7f7485d1ca8e`** (`--no-deps`), `RestartCount = 0`, `healthy`, `/health` `200`, `/ready` `200` (`database: UP`).
- All **10** other containers kept identical IDs (`restarts = 0`, `10/10` healthy + worker `health=none`). Bounded 30s + runtime observation saw `0` restarts and `0` deferred polls; **long-term stability is not claimed from a short bounded observation**.

### 10.3 Real-Time Architecture Limitation (Task 6)
- `GET /api/expenses/groups/:groupId/events` uses a **single-process in-memory `EventEmitter`** (`revisions` `Map`, `recent` `Set` capped at `10,000`, `boot` UUID). Clients treat the opaque revision only as a cache-invalidation hint and perform authoritative refreshes on reconnect, tab visibility resume (`WorkspacePage.jsx` pauses hidden tabs via `document.visibilityState` with `350 ms` / `15s` error backoff), and page reload.
- **Horizontal scaling / future Notification Service requirement**: Running >1 `expense-service` replica or fanning out to external services requires replacing the in-process `EventEmitter` with durable cross-replica distribution backed by `expense_service.expense_event_outbox` (e.g., dedicated Redis pub/sub for invalidations plus durable per-consumer delivery cursors deduplicating on `event.id`).

### 10.4 Frontend Chat Integration & Closure UI Verification
- Added `formatExpenseCardPreview(text)` ([splitMath.js](../frontend/member-app/src/features/expenses/utils/splitMath.js)) wired into `WorkspacePage.jsx` sidebar snippets (`expense` → `"Split expense"`, `settlement` → `"Settlement update"`, malformed `[[CU_EXPENSE:` → `"Expense update"`, ignores untrusted title/amount metadata, preserves normal text/media). Note: sidebar preview maps the marker prefix to a generic label without calling Expense per row; cross-group validation runs when rendering the chat message (`MessageBubble.jsx`) and calling `GET /api/expenses/groups/:groupId/cards/:kind/:entityId`.
- Added `#expense-receipt-input` + preview thumbnail (`AddExpenseModal.jsx`, fixed `react-hooks/set-state-in-effect` ESLint rule via handler-managed object URL revocation) and expandable `"Receipts"` preview/remove controls (`GroupExpensesDrawer.jsx` + `expenseService.removeReceipt`).
- **Live closure UI results** (isolated group `06e5216c-86a2-40b8-b12b-8e8c68d0ff6a`, Owner A Desktop Chrome + Member B Android 15 Chrome 124; closed `20` stale background Android tabs `21 → 1`):
  - Sidebar snippets rendered `"Split expense"` (zero raw `[[CU_EXPENSE:` leaked).
  - Modal receipt upload (`32×32` PNG generated with real zlib/CRC32; earlier `4×4` fixture had a bad IDAT CRC causing Media `500`), preview, creation (`Gate5 Receipt UI Verified`), and Media `POST /upload` `201` + `GetGroupMedia` gRPC `0` passed.
  - Drawer `"Receipts"` → `"Preview"` (`32×32` emerald image loaded) → `"Remove"` (`"No active receipts attached."`) passed.
  - Forged cross-group chat card (`POST /api/messaging/conversations/:id/messages`, `{ type: "text", body }`, `HTTP 201`) rendered **`"Expense unavailable"`** on both Desktop & Android after reload with zero leaked `FORGED_TITLE`, `99,999`, or `[[CU_EXPENSE:` (note: Messaging `message:new` emits only on Socket.IO `message:send`, not REST `POST`).
  - Temporary uploaded Media object deleted via `DELETE /api/media/:mediaId` (`200`), preserving immutable Expense/audit records.

### 10.5 Final Regressions, Invariants & Verdicts
- **Tests**: Expense **`11/11`**, Auth **`28/28`** (`20/20` + `google-oauth` `8/8`), Group **`56/56`**, Media **`8/8`** (`rest-authorization` `5/5` + `grpc-integration` `3/3`), Messaging offline **`11/11`** (`1` multi-instance Redis E2E skipped; Messaging container untouched), Frontend **`18/18`**, ESLint **`0` errors / `0` warnings**, Vite build **`0`**, Compose `default+override` **`0`** & `compose.expense.yaml` (with `EXPENSE_TLS_DIR`) **`0`**, `git diff --check` **`0`**, secret scan **`0` real secrets** (`6` benign doc/test-fixture matches).
- **Live DB invariants**: `auth_users = 22`, `profiles = 22`, `groups = 9` (`06e5216c-...` & `b2bca04b-...` each `2` members), `auth_dests = { expense: true, group: true, location: false, messaging: true }`, `account_lifecycle_deliveries(expense) = DELIVERED: 3`, `expense_event_outbox = delivered: 22` (`0` pending/leased/failed), `expenses = 8`, `receipts_total = 2`, `receipts_active = 0`, `audit_logs = 22`, `settlements = 4`, `public.media = 12`, `storage.objects = 22`, all `5` `expense_service` functions revoked from `anon`/`authenticated` (`expense_app` `EXECUTE = true`).
- **Acceptance verdicts (Phase 11.1.6)**: `CU-71` **PASS (Done)** | `CU-72` **PASS (Done)** | `CU-73` **PASS (Done)** | `CU-74` **PASS (recommend Done)** | `CU-75` **PASS (recommend Done; single-replica `/events` limitation documented)**. Do not begin Phase 12 until separately approved.

---

## 11. Phase 12.2.3–12.2.4 Payment Integration Deployment & Gate 5 Closure (2026-12-30 — COMPLETE)
- **Payment settlement receiver live-verified & closed**: Canonical `proto/expense.proto` (+ copies) adds `ConfirmVerifiedPaymentSettlement` and `RecordPaymentRefundCompensation` strictly for `payment-service` (`PAYMENT_TO_EXPENSE_GRPC_KEY`). Expense migration `005_payment_settlement_integration.up.sql` applied in Gate 2 (`4/4` legacy manual settlements preserved, `payment_refund_compensations` forced RLS).
- **Gate 5 verified on isolated group `06e5216c-...`**: Reconciled `1` `sandbox_payment` (`confirmed`) settlement and `2` immutable `payment_refund_compensations` (`DELETE` blocked `55000` by trigger and `42501` for `expense_app`); ordinary groups rejected sandbox settlements (`PERMISSION_DENIED`); disposable account `446652b4-...` `DELETED v=3` synced with `expense_event_outbox` `27 delivered / 0 open`.
- **Closed baseline container**: `4a482fea33b0` (`circleup-expense-service:phase122-payment`, `24ffb87de12b`, rollback `phase1116-reliability-45076f9ebf7d`) runs `EXPENSE_GRPC_ENABLED=true`, `EXPENSE_ALLOW_SANDBOX_SETTLEMENTS=false`, empty `EXPENSE_SANDBOX_ALLOWED_GROUP_IDS` (`/health` & `/ready` `200`, `restarts=0`, `db.js` broken-client destroy-guard active, `expRlsMissing=[]`). Manual Expense settlement flows and `EXPENSE_SPLITTING` flags remain untouched.
