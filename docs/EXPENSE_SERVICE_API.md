# CircleUp — Expense Service REST & gRPC API Reference (Phase 11)

Base URL (development, localhost-only): `http://127.0.0.1:5006`
Protected routes require `Authorization: Bearer <Supabase JWT>` verified by `auth.getUser()` + Auth gRPC `CheckUserStatus`.
All monetary values are **integer minor units (paise/cents)** passed as safe integers or digit strings (`"125050"` = `₹1,250.50`). Floating-point money is rejected.

---

## Health & Readiness

| Method | Path | Auth | Responses |
| --- | --- | --- | --- |
| `GET` | `/health` | Public | `200` `{ success: true, service: "expense-service", status: "UP" }` |
| `GET` | `/ready` | Public | `200` DB `UP` / `503` DB `DOWN` |

---

## Expenses (`/api/expenses`)

| Method | Path | Purpose | Key Validation / Status Codes |
| --- | --- | --- | --- |
| `POST` | `/api/expenses` | Create expense + participants atomically (idempotent via `clientExpenseId`) | `201` created, `200` idempotent replay, `400` invalid split/amount/participant, `403` non-member, `503` dependency outage |
| `GET` | `/api/expenses/groups/:groupId` | List group expenses (filters: `category`, `payerId`, `status`, `currency`, `fromDate`, `toDate`, `limit` 1–100, `offset`) | `200` `{ items, total, limit, offset }`, `403` non-member |
| `GET` | `/api/expenses/:expenseId` | Expense details + participants + receipts + immutable audit trail | `200`, `403`, `404` |
| `PATCH` | `/api/expenses/:expenseId` | Edit active expense (creator or group `OWNER`; requires `version`) | `200`, `403`, `409 VERSION_CONFLICT` / `EXPENSE_VOIDED` |
| `POST` | `/api/expenses/:expenseId/void` *(alias: `DELETE /api/expenses/:expenseId`)* | Soft-void expense with optional `reason` (creator or group `OWNER`; preserves row & audit) | `200`, `403`, `404`, `409 VERSION_CONFLICT` |
| `POST` | `/api/expenses/:expenseId/receipts` | Attach existing same-group Media receipt (`{ mediaId }`, verified via Media `GetGroupMedia`) | `201`, `404 RECEIPT_MEDIA_NOT_FOUND`, `409 EXPENSE_VOIDED` |

### Split Methods (`splitMethod`)
- `equal`: `floor(amount / n)`, `+1` remainder distributed deterministically by sorted `userId`.
- `exact`: each participant provides integer `shareMinor >= 0`; sum must equal `amountMinor` exactly.
- `percentage`: each participant provides `percentageBps` (`0..10000`) or `percentage` (`"33.33"`, max 2 decimals, string-parsed); total must equal `100.00%` (`10000` bps); Hamilton largest remainder allocates exact total.
- `shares`: each participant provides integer `shareWeight` (`1..1000000`); Hamilton largest remainder allocates exact total.

### Create Expense Example
```json
{
  "groupId": "00000000-0000-4000-8000-000000000010",
  "clientExpenseId": "00000000-0000-4000-8000-000000000099",
  "paidBy": "00000000-0000-4000-8000-000000000001",
  "description": "Group dinner",
  "category": "food",
  "amountMinor": "10000",
  "currency": "INR",
  "splitMethod": "equal",
  "expenseDate": "2026-12-30",
  "participants": [
    { "userId": "00000000-0000-4000-8000-000000000001" },
    { "userId": "00000000-0000-4000-8000-000000000002" },
    { "userId": "00000000-0000-4000-8000-000000000003" }
  ]
}
```

---

## Balances, Settlements & History

| Method | Path | Purpose | Key Validation / Status Codes |
| --- | --- | --- | --- |
| `GET` | `/api/expenses/groups/:groupId/balances` | Per-currency group totals, member breakdown, and simplified who-owes-whom transfers (`?currency=INR`) | `200`, `403` |
| `GET` | `/api/expenses/groups/:groupId/balances/me` | Caller's net balance and suggested transfers in group | `200`, `403` |
| `GET` | `/api/expenses/groups/:groupId/settlements` | List manual settlements (`status`, `currency`, `limit`, `offset`) | `200`, `403` |
| `POST` | `/api/expenses/groups/:groupId/settlements` | Record manual settlement (`pending`; idempotent via `clientSettlementId`; serialized via group advisory lock) | `201`, `200` replay, `403`, `409 EXCESSIVE_SETTLEMENT` / `NO_OUTSTANDING_DEBT` / `NO_OUTSTANDING_CREDIT` |
| `POST` | `/api/expenses/settlements/:settlementId/confirm` | Recipient confirms receipt (`pending → confirmed`; immutable afterward) | `200`, `403` non-recipient, `409 SETTLEMENT_CANCELLED` |
| `POST` | `/api/expenses/settlements/:settlementId/cancel` | Cancel pending settlement (initiator/parties/owner; never confirmed) | `200`, `403`, `409 SETTLEMENT_IMMUTABLE` |
| `GET` | `/api/expenses/groups/:groupId/history` | Paginated immutable audit timeline for expenses, receipts, and settlements | `200`, `403` |

Allowed manual settlement `method` values (no payment gateway in Phase 11): `manual`, `cash`, `upi_manual`, `bank_transfer_manual`.

---

## Standardized Error Codes
`UNAUTHORIZED` (`401`), `INVALID_TOKEN` (`401`), `ACCOUNT_INACTIVE` (`403`), `FORBIDDEN_GROUP_ACCESS` (`403`), `FORBIDDEN` (`403`), `FEATURE_DISABLED` (`403`), `EXPENSE_NOT_FOUND` (`404`), `SETTLEMENT_NOT_FOUND` (`404`), `RECEIPT_MEDIA_NOT_FOUND` (`404`), `VERSION_CONFLICT` (`409`), `EXPENSE_VOIDED` (`409`), `EXCESSIVE_SETTLEMENT` (`409`), `SETTLEMENT_IMMUTABLE` (`409`), `INVALID_AMOUNT` (`400`), `SPLIT_SUM_MISMATCH` (`400`), `INVALID_PERCENTAGE_TOTAL` (`400`), `DUPLICATE_PARTICIPANT` (`400`), `RATE_LIMITED` (`429`), `AUTH_UNAVAILABLE` / `GROUP_UNAVAILABLE` / `MEDIA_UNAVAILABLE` / `DATABASE_UNAVAILABLE` (`503`).

---

## Internal gRPC (`circleup.expense.v1.ExpenseService`, Port `50056`)
- `GetGroupExpenseSummary` (`group-service` only, `GROUP_TO_EXPENSE_GRPC_KEY`)
- `CheckUserHasUnsettledBalance` (`group-service` or `auth-user-service`, `GROUP_TO_EXPENSE_GRPC_KEY` / `AUTH_TO_EXPENSE_GRPC_KEY`)
- `NotifyAccountLifecycle` (`auth-user-service` only, `AUTH_TO_EXPENSE_GRPC_KEY`; preserves financial history)
- Outbound allowlists: Auth `CheckUserStatus` (`EXPENSE_TO_AUTH_GRPC_KEY`), Group `CheckMembership` / `CheckFeatureEnabled` / `CheckGroupMemberships` (`EXPENSE_TO_GROUP_GRPC_KEY`), Media `GetGroupMedia` (`EXPENSE_TO_MEDIA_GRPC_KEY`; `DeleteGroupMedia` denied).
- **Deployment status (2026-12-30)**: Phase 11.1.6 final reliability & frontend closure **complete**. `expense-service` runs `circleup-expense-service:phase1116-reliability` (`7f7485d1ca8e`, rollback `circleup-rollback/expense-service:phase111-expense-84df64ee365d`) with `db.js` active-client error handling, bounded outbox backoff/jitter, and single-CTE `CheckUserHasUnsettledBalance` (`5,130 ms` → `2,969 ms`); `004` function hardening applied (`anon`/`authenticated`/`service_role` revoked, `expense_app` retained); Auth lifecycle `expense=true` active (`AUTH_LIFECYCLE_EXPENSE_ENABLED=true`, Auth container `3c901d4dee4a`). Modal receipt upload/preview, drawer preview/remove, sidebar `formatExpenseCardPreview`, and forged cross-group card UI blocking verified on Desktop & Android (`CU-71`–`CU-75` **PASS** / recommended **Done**). Note: `GET /api/expenses/groups/:groupId/events` uses single-process in-memory `EventEmitter` (durable cross-replica distribution required for multi-replica/Notification Service). See [EXPENSE_ARCHITECTURE.md](EXPENSE_ARCHITECTURE.md#10-phase-1116-final-reliability--frontend-closure-2026-12-30).

## Phase 11.1.1 additions

All three routes use the existing verified session and active account checks. Group membership and EXPENSE_SPLITTING are mandatory. Missing or disabled flags fail closed with 403 FEATURE_DISABLED. The former optional bypass is removed.

| Method and path under /api/expenses | Contract |
| --- | --- |
| GET /groups/:groupId/cards/:kind/:entityId | Kind is expense or settlement. Return only id, groupId, kind, title, amountMinor, currency and status under data. Bad IDs return 400, unauthorized callers 401/403, absent or cross-group records 404. |
| GET /groups/:groupId/events?since=revision | Return groupId and an opaque revision. Omit since for initial synchronization. A matching revision waits up to 20 seconds. Recheck access on change, invalidate the matching group and reconnect. |
| DELETE /:expenseId/receipts/:receiptId | Uploader or owner may unlink an active receipt. Returns its ID. Missing or previously removed links return 404. Voided expenses and duplicate attachments return 409. Media objects remain intact. |

GET /:expenseId accepts an optional groupId query constraint. A mismatch returns 404. Details, participants, receipts and audit reads run sequentially on one transaction client.

Group CheckGroupMemberships takes group_id, user_id and 1?100 member_ids. Only expense-service may call it. Forward the actor JWT. A valid request returns unique user_id, is_member and role results. A denied actor receives no participant information. Expense checks all requested IDs and rejects any inactive or missing participant with INVALID_PARTICIPANT.

Events include expense.created, expense.updated, expense.voided, settlement.recorded, settlement.confirmed, settlement.cancelled, expense.receipt_attached and expense.receipt_removed. Only the opaque revision reaches the browser.
