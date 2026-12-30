# CircleUp — Payment Microservice Architecture (Phase 12.1, `CU-76`–`CU-80`)

Last updated: 2026-12-30 (Phase 12.2.4 Gate 5 **COMPLETE** — `mock_sandbox` E2E, Auth→Payment lifecycle, Desktop/Android UI, and controlled cleanup verified; sandbox flags/allowlists disabled; `CU-76`–`CU-80` **PASS for `mock_sandbox` scope**)

---

## 1. Service Ownership, Ports & Boundaries

| Service | REST Port | Internal gRPC Port | Schema | Status |
| --- | --- | --- | --- | --- |
| `location-service` | `5000` | `50053` | `location_service` | Live |
| `auth-user-service` | `5001` | `50051` | `public` | Live |
| `group-service` | `3002` | `50052` | `group_service` | Live |
| `media-service` | `5004` | `50054` | `media_service` | Live |
| `messaging-service` | `5005` | `50055` | `messaging_service` | Live |
| `expense-service` | `5006` | `50056` | `expense_service` | Live |
| **`payment-service`** | **`5007`** | **`50057`** | **`payment_service`** | **Live — Gate 5 Complete (Closed Baseline: Sandbox Off, Outbox/Reconciler/Lifecycle On)** |

Ports `5007` and `50057` were confirmed free with zero TCP listeners, Docker containers, or Compose conflicts.

Architecture strictly mirrors `expense-service`: `routes → controller → service → repository → db (RLS-scoped)`.
- **Provider-neutral adapters** (`src/providers/`): `mock_sandbox` (default, zero network, deterministic) and `razorpay_test` (strict `rzp_test_` guard; rejects `rzp_live_` hard; Orders/Webhooks/Refunds test-mode only).
- **Zero live credentials, zero real money movement, zero automated P2P payouts.**

---

## 2. Payment State Machine

```mermaid
stateDiagram-v2
    [*] --> pending: createPaymentRequest
    pending --> processing: createAttempt (order created)
    pending --> cancelled: cancelRequest
    pending --> expired: TTL elapsed / order.expired webhook
    processing --> confirmed: verified payment.captured webhook
    processing --> failed: verified payment.failed webhook
    processing --> expired: verified order.expired webhook
    failed --> processing: retry createAttempt
    failed --> cancelled: cancelRequest
    failed --> expired: order.expired webhook
    confirmed --> refunded: full refund processed
```

- **Monotonic webhook ordering (`paymentStateMachine.js`)**: `captured` (`rank 50`) can **never** be downgraded to `failed`, `expired`, `pending`, or `authorized`. Stale/out-of-order events are recorded as `ignored_stale`.
- **Frontend callbacks are untrusted**: There is **no** REST endpoint that accepts client-supplied `status: "confirmed"` or `providerTransactionId`. Even sandbox simulation (`POST /api/payments/attempts/:id/sandbox-simulate`) is gated to `mock_sandbox` mode and routes through the HMAC-SHA256 raw-body webhook pipeline.

---

## 3. Database Schema, Immutability & Forced RLS (`CU-76`)

Migrations (`payment_service` schema — **applied in Phase 12.2.1 Gate 2** at `2026-12-30T15:01:48.496Z`, `payment_app` kept `NOLOGIN`, `0` business rows):
- `services/payment-service/migrations/001_create_payment_tables.{up,down}.sql`
- `services/payment-service/migrations/002_payment_rls_and_transactions.{up,down}.sql`
- `services/payment-service/migrations/003_payment_reconciliation_queue.{up,down}.sql`

Tables (`payment_service` schema, all 9 data/lifecycle/audit/outbox tables have `ENABLE` + `FORCE ROW LEVEL SECURITY`):
1. `payment_requests` — integer `amount_minor BIGINT > 0`, `currency CHAR(3)`, `sandbox_mode = TRUE` CHECK, `UNIQUE (id, group_id)`, `UNIQUE (group_id, created_by, idempotency_key)`, `payer_user_id <> recipient_user_id`.
2. `payment_attempts` — unique `provider_order_id`, composite FK `(payment_request_id, group_id)`, `UNIQUE (payment_request_id, client_attempt_id)`.
3. `payment_webhook_events` — `UNIQUE (provider, provider_event_id)`, `payload_sha256 CHAR(64)`, `signature_verified = TRUE` CHECK (same event ID + modified payload returns `409 WEBHOOK_PAYLOAD_MISMATCH`).
4. `payment_transactions` — unique `provider_transaction_id`, partial unique index allowing strictly **one** confirmed/refunded transaction per `payment_request_id`; trigger `guard_payment_transaction_immutability` raises SQLSTATE `55000` on `DELETE` or mutation of core financial columns.
5. `payment_refunds` — unique `provider_refund_id`, `UNIQUE (payment_transaction_id, idempotency_key)`, trigger `verify_refund_ceiling` (`FOR UPDATE`) prevents cumulative refunds exceeding transaction `amount_minor` (`23514`).
6. `payment_audit_logs` — append-only immutable (`55000` on `UPDATE`/`DELETE`).
7. `payment_event_outbox` — transactional event queue (`SKIP LOCKED`, `lease_token`, bounded exponential backoff + ±20% jitter) for future Notification Service cross-replica fan-out.
8. `account_lifecycle_state` / `account_lifecycle_events` — monotonic `account_version` tracking preserving financial history.
9. `schema_migrations` — ledger (`001`, `002`).

Runtime role `payment_app`: `NOLOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE`, zero `DELETE` grants, narrow column-level `UPDATE` grants on `payment_transactions` and `payment_event_outbox`. Helper functions (`SET search_path = ''`) revoked from `PUBLIC` and granted only to `payment_app`.

### Active-client DB Reliability Note (Resolved in Both Services — Phase 12.1.1)
During disposable PG17 `pg_terminate_backend` testing, `pg` emitted a delayed secondary `'error'` (`Connection terminated unexpectedly`) after `57P01` when `release(true)` tore down the dead socket. Both `services/payment-service/src/config/db.js` and `services/expense-service/src/config/db.js` now attach a silent destroy-guard specifically to discarded `broken === true` clients (never on healthy pooled clients) and classify `"not queryable"` as transient (`uncaughtException = 0`, listener count stable across 3 pooled checkouts). Live `expense-service` container (`7f7485d1ca8e`) remains untouched until Phase 12.2 rebuild approval.

---

## 4. Webhook Verification & Expense Integration (`CU-78`)

- `POST /api/payments/webhooks/:provider` mounts `express.raw({ type: () => true, limit: "64kb" })` **before** `express.json()` so HMAC-SHA256 verification uses exact untouched raw bytes (`crypto.timingSafeEqual`).
- Invalid/missing signatures return `401 INVALID_SIGNATURE` before JSON parsing or DB writes.
- Reconciliation checks `amount_minor`, `currency`, and `payer_user_id` against locked server DB rows (`pg_advisory_xact_lock` per group + `FOR UPDATE`).
- Duplicate concurrent `payment.captured` webhooks produce strictly **one** `payment_transactions` row and atomically enqueue strictly **one** `payment_reconciliation_jobs` row (`services/payment-service/migrations/003_payment_reconciliation_queue.{up,down}.sql`, service-only `SELECT`/`UPDATE` RLS, group+service `INSERT` without `RETURNING`).
- `reconciliationWorker.js` drains jobs with `FOR UPDATE SKIP LOCKED`, `lease_token` fencing, and bounded exponential backoff + jitter (`completed` / `failed` after 8 attempts). Payment capture remains `confirmed` independently of Expense sync (`settlement_sync_status`: `pending` → `synced` / `failed`).
- Processed refunds atomically enqueue `refund_compensation` jobs calling `RecordPaymentRefundCompensation`, which appends immutable entries in `expense_service.payment_refund_compensations` (`55000` on `UPDATE`/`DELETE`) without deleting or mutating confirmed settlements.
- **Sandbox isolation**: `ConfirmVerifiedPaymentSettlement` rejects `sandbox_mode = true` unless `EXPENSE_ALLOW_SANDBOX_SETTLEMENTS=true` AND `group_id` is in `EXPENSE_SANDBOX_ALLOWED_GROUP_IDS` (`PERMISSION_DENIED` on ordinary groups). Existing manual Expense settlement APIs remain **100% intact** (`payment_source`: `'manual'` | `'simulated_sandbox'` | `'verified_provider'`).

---

## 5. Internal gRPC, TLS & 5 Payment Directional Key Pairs (`CU-79`, Gate 3 Complete)

Canonical protos: `proto/payment.proto` and updated `proto/expense.proto` (synced across `expense-service`, `payment-service`, `group-service`, `auth-user-service`). Unused `EXPENSE_TO_PAYMENT_GRPC_KEY` remains removed. **Key count reconciliation**: CircleUp previously held **16** matched directional pairs (incl. `AUTH_TO_MESSAGING_GRPC_KEY`; prior prose counted 15). Adding the **5** Payment pairs brings the verified total to **`21/21` matched & unique** (all 16 pre-existing keys unchanged; zero values printed).

| Direction | Env Key (gitignored `.env`) | SHA-256 Prefix (12 hex) | Allowed RPCs | Gate 3 Status |
| --- | --- | --- | --- | --- |
| `payment-service → auth-user-service:50051` | `PAYMENT_TO_AUTH_GRPC_KEY` | `186384fa2089` | `CheckUserStatus` | Distributed + TLS authz verified |
| `payment-service → group-service:50052` | `PAYMENT_TO_GROUP_GRPC_KEY` | `3b080425d316` | `CheckMembership`, `CheckFeatureEnabled`, `CheckGroupMemberships` | Distributed + TLS authz verified |
| `payment-service → expense-service:50056` | `PAYMENT_TO_EXPENSE_GRPC_KEY` | `8cf316ef2e7e` | `ConfirmVerifiedPaymentSettlement`, `RecordPaymentRefundCompensation` | Distributed + TLS/sandbox E2E verified |
| `auth-user-service → payment-service:50057` | `AUTH_TO_PAYMENT_GRPC_KEY` | `02b6d66e02c7` | `NotifyAccountLifecycle`, `CheckUserHasPendingPayments` | Distributed + TLS authz verified (`payment=false`) |
| `group-service → payment-service:50057` | `GROUP_TO_PAYMENT_GRPC_KEY` | `4f0645fb8f37` | `GetGroupPaymentSummary`, `CheckUserHasPendingPayments` | Distributed + TLS authz verified |

Signed TLS certificate (`%LOCALAPPDATA%\CircleUp\payment-integration-tls\`, user-only ACL, outside Git): `payment.crt` (`OK`, `sslserver`, `DNS:payment-service`, `CN=payment-service`, `CA:FALSE`, `critical Digital Signature, Key Encipherment`, `TLS Web Server Authentication`, serial `7DAF4C4479874291ACE4B427A55F0AF4673F7A5F`, leaf SHA-256 `AA:E4:63:18:55:E3:41:63:96:F8:31:83:62:44:53:CA:D3:99:31:2A:E8:FA:07:35:3A:4D:2D:4B:A8:8E:10:65`, valid `Dec 30 15:12:22 2026 GMT` → `Dec 30 15:12:22 2027 GMT`, active Root CA `EA:6E:76:49:...`, `key_eq_csr=true`, `key_eq_crt=true`, `csr_eq_crt=true`).

---

## 6. Real-Time Channel & Future Notification Service

`GET /api/payments/groups/:groupId/events` uses a single-process in-memory `EventEmitter` (same pattern as Expense). Multi-replica deployments and the upcoming Notification Service **must** consume `payment_service.payment_event_outbox` durably with per-consumer cursors deduplicating on `event.id`.

---

## 7. Production Provider & Regulatory Limitations

- **Merchant checkout ≠ P2P UPI**: Official Razorpay `Orders API` collects funds into a **single merchant account**. It does **not** permit unrestricted member-to-member UPI transfers.
- **Marketplace routing / payouts**: Split settlements or member payouts (e.g., Razorpay Route, RazorpayX) require business KYC, escrow/nodal compliance, RBI payment-aggregator rules, tax/GST invoicing, and explicit legal/compliance approval.
- Keep `sandbox_mode = TRUE` and `PAYMENT_PROVIDER = mock_sandbox` (or `razorpay_test` for merchant-checkout simulation only) until formal compliance sign-off.

---

## 8. Exact Phase 12.2 Deployment Gates & Rollback Strategy

1. **Gate 1 — Local integration acceptance (COMPLETE in Phase 12.1.1)**: Payment `8/8` (incl. real Payment → Expense TLS gRPC, Auth `006`, crash recovery, refund compensations, `001`–`003` replay/rollback), Expense `11/11`, Auth `28/28`, Group `56/56`, Media `8/8`, Messaging offline `11/11` (`1` skip), Frontend `20/20`, lint `0/0`, build `0`, Compose `0/0/0`, `diff_check=0`, `0` secrets.
2. **Gate 2 — Fresh database backup & migrations (COMPLETE in Phase 12.2.1 — `2026-12-30T15:01:48.496Z`)**: Direct IPv6 TLS 1.3 backup `circleup-supabase-pre-payment-20261230T145203Z` (`726,503 B`, `pg_stat_ssl=true`) verified & offline-rehearsed. Applied within approved window `2026-12-30T15:01:00Z`–`16:01:00Z`: Payment `001`–`003` atomic (`payment_app` `NOLOGIN/NOBYPASSRLS/NOSUPERUSER/NOCREATEDB/NOCREATEROLE`, `10/10` runtime tables forced RLS, `0` `DELETE` grants, `6/6` fns restricted to `payment_app`), Expense `005` (`4/4` manual settlements preserved, `payment_refund_compensations` forced RLS), Auth `006` (`payment=false`, `21` deliveries intact). All `11/11` containers untouched (`restarts=0`), all `8` HTTP/`ready` probes `200`.
3. **Gate 3 — TLS certificates & 5 directional credentials (COMPLETE in Phase 12.2.2)**: Signed `payment.crt` verified (`OK`, unique serial `7DAF4C4479874291ACE4B427A55F0AF4673F7A5F`, leaf FP `AA:E4:63:18:...`, active Root CA `EA:6E:76:49:...`, `key_eq_csr=true`, `key_eq_crt=true`, `csr_eq_crt=true`, `CN=payment-service`, `SAN=DNS:payment-service`, `CA:FALSE`, `serverAuth`, valid `2026-12-30` → `2027-12-30`, user-only ACL). **21/21** directional keys revalidated matched & unique (**16/16** pre-existing unchanged, **5/5** new Payment). **`72/72` Gate 3 tests pass**, Compose `0/0/0`, `payment_app` `NOLOGIN`, `payment` lifecycle `false`, `sandbox_sim=false`, `outbox=false`, `reconciler=false`, **`11/11` containers unchanged (`restarts=0`)**.
4. **Gate 4 — Scoped Docker deployment (COMPLETE in Phase 12.2.3)**:
   - **Runtime DB**: `payment_app` `LOGIN` provisioned privately (256-bit CSPRNG hex, `rolbypassrls=false`, `rolsuper=false`, `rolcreatedb=false`, `rolcreaterole=false`, `0` cross-schema/destructive grants; minor note: read-only `SELECT` on `schema_migrations`). `PAYMENT_MOCK_WEBHOOK_SECRET` (256-bit CSPRNG) & `PAYMENT_PROVIDER=mock_sandbox` configured privately (`RAZORPAY_*` empty).
   - **Deployed containers & rollback tags** (`12/12` running, `11/11` healthy + worker `running`, `restarts=0`, `8/8` unrelated preserved, non-root `node`, `0` image/log/dist secrets):
     - `circleup-team-auth-user-service-1`: **`03742ae5e8ce`** (`circleup-auth-service:phase122-payment`, `e8ff6abd7f1f`) | rollback `circleup-rollback/auth-user-service:phase111-expense-4d7b297e6b83` (`4d7b297e6b83`)
     - `circleup-team-group-service-1`: **`544375dcd4f9`** (`circleup-group-service:phase122-payment`, `4a1099534bf3`) | rollback `circleup-rollback/group-service:phase111-expense-30b9d4ccf5c1` (`30b9d4ccf5c1`)
     - `circleup-expense-expense-service-1`: **`d086a887979d`** (`circleup-expense-service:phase122-payment`, `24ffb87de12b`) | rollback `circleup-rollback/expense-service:phase1116-reliability-45076f9ebf7d` (`45076f9ebf7d`)
     - `circleup-payment-payment-service-1`: **`cfca3f65a514`** (`circleup-payment-service:phase122-runtime`, `2f92be0cb1bb`, `127.0.0.1:5007:5007`, internal `50057`, `PAYMENT_GRPC_ENABLED=true`)
   - **Disabled flags verified live**: `PAYMENT_ALLOW_SANDBOX_SIMULATION=false`, `PAYMENT_OUTBOX_ENABLED=false`, `PAYMENT_RECONCILIATION_ENABLED=false`, `AUTH_LIFECYCLE_PAYMENT_ENABLED=false`, `EXPENSE_ALLOW_SANDBOX_SETTLEMENTS=false`, DB `payment=false`, `PAYMENTS` feature rows `0`.
   - **Verification**: `10/10` HTTP/`ready` `200`, `4/4` unauth/bad-sig `401`, `32/32` live container TLS/authz/negative probes (incl. sandbox settlement rejected `code=7`, `A2E=0`, `A2G=0`, `G2E=0`), **`108/108`** regression tests + lint `0` + build `0` + Compose `0/0/0`.
   - **Gate 5 gap note**: `auth-user-service` image does not yet include `src/proto/payment.proto` or an Auth→Payment lifecycle client (`AUTH_LIFECYCLE_PAYMENT_ENABLED=false`); wire before enabling live Auth-to-Payment lifecycle dispatch in Gate 5. Note also `docker-compose.yml` requires `CIRCLEUP_CERT_DIR=%LOCALAPPDATA%\CircleUp\group-tls` for `group-service`.
5. **Gate 5 — Live synthetic sandbox acceptance & controlled cleanup (COMPLETE in Phase 12.2.4)**:
   - **Deployed hardened baseline (`12/12` running, `11/11` healthy + worker `running`, `restarts=0`, `user=node`/`1000:1000`, `0` secrets)**:
     - Auth: `5bbcf9f799a5` (`circleup-auth-service:phase1224-payclient`, `7373955d595b`; `src/grpc/client/payment.proto` + `payment.client.js`, `AUTH_LIFECYCLE_PAYMENT_ENABLED=true`, `deleteAccount()` pending-payment guard `409 PENDING_PAYMENTS_EXIST` + fail-closed `503`, `suspendAccount()` unblocked; DB `account_lifecycle_destinations.payment=true`).
     - Group: `544375dcd4f9` (`circleup-group-service:phase122-payment`, `4a1099534bf3`).
     - Expense: `4a482fea33b0` (`circleup-expense-service:phase122-payment`, `24ffb87de12b`; `EXPENSE_ALLOW_SANDBOX_SETTLEMENTS=false`, allowlist empty).
     - Payment: `fec2df6a4867` (`circleup-payment-service:phase1224-sandbox`, `2c109c755133`; ISO-4217 `normalizeCurrency()` fix rejecting `"XYZ"` `400 INVALID_CURRENCY`, fail-closed `PAYMENT_SANDBOX_ALLOWED_GROUP_IDS`, `PAYMENT_ALLOW_SANDBOX_SIMULATION=false`, allowlist empty, `PAYMENT_OUTBOX_ENABLED=true`, `PAYMENT_RECONCILIATION_ENABLED=true`, `PAYMENT_GRPC_ENABLED=true`, `RAZORPAY_*` empty).
   - **Two bugs caught & fixed**: (1) `normalizeCurrency()` accepted `"XYZ"` → fixed with `Intl.supportedValuesOf("currency")`; (2) Android `Simulate Paid` timed out at `12s` (`20,103 ms` remote Supabase latency) → bumped `paymentHttp` timeout `12s → 30s`.
   - **Live E2E & UI (`06e5216c-...`, Desktop Chrome + Android 15 Chrome)**: Auth/feature/validation/state/HMAC/replay/stale/Expense reconciliation/refund ceiling (`10000` + `15000`, `409` over-refund)/cross-group card isolation/forced RLS (`rlsZero=0`)/immutability (`55000` trigger, `42501` `payment_app` `DELETE`) all **PASS**. Android `Pay (Sandbox)` → `Simulate Paid` (`200`), live Desktop auto-update, reload persistence (`Sandbox Paid`, `125.00`, `SANDBOX`, matches API `status=confirmed`), forged card (`Payment unavailable`, zero leaked metadata).
   - **Auth→Payment lifecycle (`446652b4-...`, disposable non-admin, `owned=0`)**: `ACTIVE` `200` → `SUSPENDED v1` delivered to 4 destinations + `403` → `ACTIVE v2` delivered to 4 + `200` → `DELETE` blocked `409 PENDING_PAYMENTS_EXIST` → cancel via API → `DELETE 200` → `DELETED v3` delivered to 4 + auto membership cleanup (`members=2`, `hasDisp=false`) + historical request `cancelled` preserved. Duplicate replay `{accepted:true,duplicate:true,stale:false}`, stale replay `{accepted:false,duplicate:false,stale:true}`.
   - **Controlled cleanup & final verification**: `PAYMENTS=false` on `06e5216c-...` (`ENABLED_PAYMENTS_COUNT=0`, `OTHER_GROUPS=8` untouched); `POST .../sandbox-simulate` → `403 SANDBOX_SIMULATION_DISABLED`; `POST/GET .../requests` → `403 FEATURE_DISABLED`; unauth `401`; ordinary group `403 FORBIDDEN_GROUP_ACCESS`. Queues drained (`payment_event_outbox=23 delivered / 0 open`, `payment_reconciliation_jobs=3 completed / 0 open`, `expense_event_outbox=27 delivered / 0 open`, `account_lifecycle_deliveries=33 DELIVERED / 0 non-delivered`).
   - **Regressions**: **`137/137` runnable tests pass** (Auth `28/28`, Group `55/55`, Expense `8/8`, Payment `9/9` + `2/2` PG17/12.1.1, Messaging offline `15/15` w/ `2` PG/Redis skips, Frontend `20/20`), ESLint `0`, Vite build `0`, Compose `0/0/0`, `git diff --check` `0`, `DIST_SECRET_HITS=0`, `LOG_SECRET_HITS=0` (`163` lines).
   - **Documented limitations**: Only `mock_sandbox` was live-tested (`razorpay_test` merchant-checkout **NOT live-tested**; production disabled); `/events` uses single-replica in-memory `EventEmitter` (multi-replica/Notification Service must consume `payment_event_outbox`); Supavisor pooler→Postgres internal hop reports `pg_stat_ssl=false` (client→pooler uses CA-verified `verify-full`); `payment_app` retains read-only `SELECT` on `payment_service.schema_migrations`.
   - **Rollback**: Stop/remove `payment-service`; revert Auth (`phase1224-payclient-7373955d595b` / `phase122-payment-e8ff6abd7f1f` / `phase111-expense-4d7b297e6b83`), Group (`30b9d4ccf5c1`), Expense (`24ffb87de12b` / `45076f9ebf7d`), or Payment (`2f92be0cb1bb`); keep `payment_service` and `expense_service.payment_refund_compensations` intact (never run destructive `.down.sql` on populated data).

---

## 9. Proposed Phase 11 Git Checkpoint & Scoped Commit Plan (NOT Executed)

Currently `git status --short` lists **150** modified/untracked paths (`HEAD` = `15e8a75`). Suggested non-destructive split before Phase 12.2 deployment:
1. `chore(docker): add root .dockerignore and compose overrides` (`.dockerignore`, `docker-compose.override.yml`, `compose.livekit.yaml`, `compose.messaging-redis.yaml`, `compose.expense.yaml`).
2. `feat(proto): canonical group, location, messaging, and expense protos` (`proto/*` + service copies excluding `payment.proto`).
3. `feat(messaging,auth,group,location): lifecycle outbox, RLS hardening, Google OAuth, and calling fixes` (scoped Phase 6–10 changes across existing 5 services + `livekit/`).
4. `feat(expense): Phase 11 microservice, migrations 001–004, reliability fixes, and frontend UI` (`services/expense-service/`, `frontend/member-app/src/features/expenses/`, `expenseService.js`, `expense-math.test.mjs`).
5. `docs: Phase 9–11 status, architecture, API, and recovery reports` (`docs/` excluding Payment docs).
6. Separate Phase 12.1 commit later: `feat(payment): local Phase 12.1 sandbox microservice, migrations, and Member App UI` (`services/payment-service/`, `proto/payment.proto`, `compose.payment.yaml`, `frontend/member-app/src/features/payments/`, `paymentService.js`, `payment-format.test.mjs`, Payment docs).
*(Do **not** commit `.env*`, `certs/`, `*.key`, `*.pem`, `*.crt`, backups, or `tests/db_tls_diag.mjs`.)*
