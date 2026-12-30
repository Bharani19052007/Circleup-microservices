# CircleUp — Payment Service REST & gRPC API Reference (Phase 12.2.4 Closed Baseline)

Base URL (localhost-only): `http://127.0.0.1:5007`
Protected routes require `Authorization: Bearer <Supabase JWT>` verified by `auth.getUser()` + Auth gRPC `CheckUserStatus`, Group membership, and `PAYMENTS` feature flag (`403 FEATURE_DISABLED` fail-closed).
All monetary amounts are **integer minor units** (`"10000"` = `₹100.00`). Floating-point values are rejected (`400 INVALID_AMOUNT`).

---

## Health & Readiness

| Method | Path | Auth | Response |
| --- | --- | --- | --- |
| `GET` | `/health` | Public | `200` `{ success: true, service: "payment-service", status: "UP", sandboxMode: true }` |
| `GET` | `/ready` | Public | `200` DB `UP` / `503` DB `DOWN` |

---

## Authenticated Payment REST API (`/api/payments`)

| Method | Path | Purpose | Key Rules / Status Codes |
| --- | --- | --- | --- |
| `POST` | `/groups/:groupId/requests` | Create sandbox payment request (idempotent via `idempotencyKey`) | `201` created, `200` replay, `400` invalid amount/parties/member, `403` non-member or `FEATURE_DISABLED`, `409` exceeds outstanding balance |
| `GET` | `/groups/:groupId/requests` | List group payment requests (`direction=all\|incoming\|outgoing`, `status`, `limit` 1–100, `offset`) | `200` `{ items, total, limit, offset }` |
| `GET` | `/requests/:requestId` | Request details + confirmed transaction (if any) | `200`, `403`, `404` |
| `POST` | `/requests/:requestId/cancel` | Cancel eligible `pending` or `failed` request (parties/creator/OWNER) | `200`, `403`, `409 REQUEST_NOT_CANCELLABLE` |
| `POST` | `/requests/:requestId/attempts` | Create sandbox checkout order (payer only; idempotent via `clientAttemptId`) | `201`, `200` replay, `403` non-payer, `409 REQUEST_EXPIRED` / invalid state |
| `POST` | `/attempts/:attemptId/sandbox-simulate` | **Test-only (`mock_sandbox`)**: signs a synthetic raw-body webhook and feeds it through `handleWebhook` | `200`, `403 SANDBOX_SIMULATION_DISABLED` in non-mock/prod mode |
| `GET` | `/groups/:groupId/transactions` | List verified payment transactions (`status`, `limit`, `offset`) | `200` |
| `POST` | `/transactions/:transactionId/refunds` | Partial or full refund (recipient or OWNER; idempotent via `idempotencyKey`) | `201`, `200` replay, `403`, `409 REFUND_EXCEEDS_REMAINING` |
| `GET` | `/groups/:groupId/cards/:entityId` | Authoritative minimal chat-card projection (`id, groupId, title, amountMinor, currency, status, sandboxMode, provider`) | `200`, `403`, `404` (cross-group rejected) |
| `GET` | `/groups/:groupId/events?since=revision` | Long-poll opaque cache-invalidation revision (single-process `EventEmitter`) | `200` `{ groupId, revision }` |

---

## Provider Webhooks (Raw-Body HMAC-SHA256)

| Method | Path | Signature Header | Event ID Header |
| --- | --- | --- | --- |
| `POST` | `/api/payments/webhooks/mock_sandbox` | `x-circleup-sandbox-signature` | `x-circleup-event-id` |
| `POST` | `/api/payments/webhooks/razorpay_test` | `x-razorpay-signature` | `x-razorpay-event-id` |

Mounted **before** `express.json()` using `express.raw({ type: () => true, limit: "64kb" })`.
- Missing/invalid HMAC signature → `401 INVALID_SIGNATURE` before DB access.
- Same `(provider, event_id)` + identical SHA-256 → `{ status: "ignored_duplicate", duplicate: true }`.
- Same `(provider, event_id)` + **different** SHA-256 → `409 WEBHOOK_PAYLOAD_MISMATCH`.
- Amount / currency / payer mismatch → `{ status: "rejected", reason: "..." }` (never confirms).
- Out-of-order downgrade (e.g., `payment.failed` after `payment.captured`) → `{ status: "ignored_stale" }`.

---

## Internal gRPC (`circleup.payment.v1.PaymentService`, Port `50057`)

- `GetGroupPaymentSummary` (`group-service` only, `GROUP_TO_PAYMENT_GRPC_KEY`)
- `CheckUserHasPendingPayments` (`group-service` or `auth-user-service`)
- `NotifyAccountLifecycle` (`auth-user-service` only, `AUTH_TO_PAYMENT_GRPC_KEY`; monotonic `account_version`, preserves financial history)
- Outbound allowlists (**5 minimal directional pairs total; unused `EXPENSE_TO_PAYMENT_GRPC_KEY` removed**): Auth `CheckUserStatus` (`PAYMENT_TO_AUTH_GRPC_KEY`), Group `CheckMembership` / `CheckFeatureEnabled` / `CheckGroupMemberships` (`PAYMENT_TO_GROUP_GRPC_KEY`), Expense `ConfirmVerifiedPaymentSettlement` & `RecordPaymentRefundCompensation` (`PAYMENT_TO_EXPENSE_GRPC_KEY`; live-verified in Phase 12.2.4 with fail-closed sandbox group-allowlist guards).

Gates 2–5 are **complete** (2026-12-30): `circleup-payment-payment-service-1` (`fec2df6a4867`, `circleup-payment-service:phase1224-sandbox`) is live on `127.0.0.1:5007` with internal TLS gRPC on `50057` (`/health` & `/ready` `200`, unauth `401`). Closed baseline flags: `PAYMENT_GRPC_ENABLED=true`, `PAYMENT_OUTBOX_ENABLED=true`, `PAYMENT_RECONCILIATION_ENABLED=true`, `AUTH_LIFECYCLE_PAYMENT_ENABLED=true`, DB `account_lifecycle_destinations.payment=true`; sandbox mutation flags and allowlists are disabled (`PAYMENT_ALLOW_SANDBOX_SIMULATION=false`, `EXPENSE_ALLOW_SANDBOX_SETTLEMENTS=false`, allowlists empty, `RAZORPAY_*` empty, `ENABLED_PAYMENTS_COUNT=0`). Post-cleanup probes verified `POST .../sandbox-simulate` → `403 SANDBOX_SIMULATION_DISABLED` and `POST/GET .../requests` → `403 FEATURE_DISABLED`. Only `mock_sandbox` was live-tested (`razorpay_test` not live-tested; production disabled).
