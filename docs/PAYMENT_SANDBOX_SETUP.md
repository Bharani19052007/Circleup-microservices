# CircleUp — Payment Sandbox & Razorpay Test-Mode Setup (Phase 12.1)

**Warning:** Never use live Razorpay keys (`rzp_live_*`), real bank credentials, or production webhook secrets during development. The adapter enforces a hard check rejecting any key that does not start with `rzp_test_`.

---

## Option A — Default Zero-Network Mock Sandbox (`mock_sandbox`)

Used automatically in Phase 12.1 local development and automated tests:
```env
PAYMENT_PROVIDER=mock_sandbox
PAYMENT_ALLOW_SANDBOX_SIMULATION=true
PAYMENT_MOCK_WEBHOOK_SECRET=<generate-64-hex-outside-git>
```
- Deterministic orders (`mock_order_*`), transactions (`mock_pay_*`), and refunds (`mock_rfnd_*`).
- `POST /api/payments/attempts/:attemptId/sandbox-simulate` constructs a synthetic webhook JSON payload, signs the exact raw bytes with `PAYMENT_MOCK_WEBHOOK_SECRET` (HMAC-SHA256), and routes it through `handleWebhook`.
- Set `PAYMENT_ALLOW_SANDBOX_SIMULATION=false` in staging/production Compose templates.
- Gate 5 complete (2026-12-30): `mock_sandbox` live E2E, Auth→Payment lifecycle, Desktop/Android UI, and controlled cleanup verified on isolated group `06e5216c-86a2-40b8-b12b-8e8c68d0ff6a`. Closed baseline container `circleup-payment-payment-service-1` (`fec2df6a4867`, `circleup-payment-service:phase1224-sandbox`) keeps `PAYMENT_PROVIDER=mock_sandbox`, `PAYMENT_GRPC_ENABLED=true`, `PAYMENT_OUTBOX_ENABLED=true`, `PAYMENT_RECONCILIATION_ENABLED=true`, `AUTH_LIFECYCLE_PAYMENT_ENABLED=true` (DB `payment=true`), empty `RAZORPAY_*`, `PAYMENT_ALLOW_SANDBOX_SIMULATION=false`, `EXPENSE_ALLOW_SANDBOX_SETTLEMENTS=false`, empty `*_SANDBOX_ALLOWED_GROUP_IDS`, and `PAYMENTS=false` on all groups (`0` enabled). Note: `mock_sandbox` is live-verified; `razorpay_test` was **NOT live-tested**; production payments remain disabled. Historical immutable records preserved (`requests=7, tx=2, refunds=2, audit=23, outbox=23 delivered, recon=3 completed`).

---

## Option B — Razorpay Test Mode (`razorpay_test`, Optional Future Evaluation)

Officially supported sandbox flows (based on Razorpay docs):
1. Create a Razorpay account and switch the Dashboard toggle strictly to **Test Mode**.
2. Generate **Test API Keys** (`rzp_test_...` + secret) under *Account & Settings → API Keys*. Never commit or paste them into chat.
3. Configure a **Test Mode Webhook Secret** and subscribe to:
   - `payment.authorized`, `payment.captured`, `order.paid`, `payment.failed`, `order.expired`
   - `refund.created`, `refund.processed`, `refund.failed`
4. **Localhost limitation**: Razorpay cannot deliver webhooks to `http://localhost:5007`. Use an approved HTTPS tunnel (e.g., `zrok` — avoid blocked tunnel domains) pointing to `/api/payments/webhooks/razorpay_test`.
5. Store credentials strictly in gitignored `services/payment-service/.env`:
   ```env
   PAYMENT_PROVIDER=razorpay_test
   PAYMENT_ALLOW_SANDBOX_SIMULATION=false
   RAZORPAY_TEST_KEY_ID=rzp_test_...
   RAZORPAY_TEST_KEY_SECRET=<private>
   RAZORPAY_WEBHOOK_SECRET=<private>
   ```
6. Note that Razorpay retries webhooks with exponential backoff for up to 24 hours; CircleUp deduplicates by `(provider, x-razorpay-event-id)` and verifies `X-Razorpay-Signature` with `crypto.timingSafeEqual` against the raw request body.

---

## Supported vs Unsupported Flows

- **Supported in Test Mode (mock_sandbox live-verified; `razorpay_test` NOT live-tested)**: Merchant checkout Orders (`POST /v1/orders`), raw-body HMAC webhook verification, full/partial refunds (`POST /v1/payments/:id/refund`), duplicate/stale/out-of-order replay safety, durable `payment_reconciliation_jobs` retry recovery, and append-only refund compensating entries on allowlisted synthetic Expense test groups (`EXPENSE_ALLOW_SANDBOX_SETTLEMENTS=true` + `EXPENSE_SANDBOX_ALLOWED_GROUP_IDS`). Ordinary groups reject sandbox settlements (`PERMISSION_DENIED`).
- **Known runtime notes**: Supavisor Session pooler client→pooler uses CA-verified `verify-full` TLS, while the internal pooler→Postgres hop reports `pg_stat_ssl=false`. Single-replica `/events` uses an in-memory `EventEmitter`. Remote Supabase latency spikes (`4–20 s`) prompted raising `paymentHttp` timeout from `12s` to `30s`.
- **NOT supported / NOT enabled in Phase 12**:
  - Unrestricted person-to-person (P2P) UPI transfers between CircleUp members.
  - Razorpay Route sub-merchant splitting or RazorpayX automated bank/UPI payouts (require KYC, nodal/escrow compliance, and legal sign-off).
  - Real-money transactions of any kind.
