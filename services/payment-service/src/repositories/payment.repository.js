// Parameterized SQL repository for payment_service. Always run inside db.js transactions.

export function createPaymentRepository() {
    return {
        async lockGroup(client, groupId) {
            await client.query("SELECT pg_advisory_xact_lock(hashtext('cu_pay_grp:' || $1::text))", [groupId]);
        },

        async findRequestGroupId(client, requestId) {
            const { rows } = await client.query(
                "SELECT group_id FROM payment_service.payment_requests WHERE id = $1 LIMIT 1",
                [requestId]
            );
            return rows[0]?.group_id ?? null;
        },

        async findAttemptGroupId(client, attemptId) {
            const { rows } = await client.query(
                "SELECT group_id FROM payment_service.payment_attempts WHERE id = $1 LIMIT 1",
                [attemptId]
            );
            return rows[0]?.group_id ?? null;
        },

        async findTransactionGroupId(client, txId) {
            const { rows } = await client.query(
                "SELECT group_id FROM payment_service.payment_transactions WHERE id = $1 LIMIT 1",
                [txId]
            );
            return rows[0]?.group_id ?? null;
        },

        async findRequestByIdempotency(client, { groupId, createdBy, idempotencyKey }) {
            const { rows } = await client.query(
                `SELECT * FROM payment_service.payment_requests
                 WHERE group_id = $1 AND created_by = $2 AND idempotency_key = $3
                 LIMIT 1`,
                [groupId, createdBy, idempotencyKey]
            );
            return rows[0] ?? null;
        },

        async insertRequest(client, data) {
            const { rows } = await client.query(
                `INSERT INTO payment_service.payment_requests (
                    group_id, payer_user_id, recipient_user_id, created_by,
                    expense_settlement_id, amount_minor, currency, description, notes,
                    provider, sandbox_mode, status, idempotency_key, expires_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,TRUE,'pending',$11,$12)
                RETURNING *`,
                [
                    data.groupId,
                    data.payerUserId,
                    data.recipientUserId,
                    data.createdBy,
                    data.expenseSettlementId,
                    data.amountMinor,
                    data.currency,
                    data.description,
                    data.notes,
                    data.provider,
                    data.idempotencyKey,
                    data.expiresAt
                ]
            );
            return rows[0];
        },

        async getRequestById(client, requestId, { forUpdate = false } = {}) {
            const { rows } = await client.query(
                `SELECT * FROM payment_service.payment_requests WHERE id = $1${forUpdate ? " FOR UPDATE" : ""}`,
                [requestId]
            );
            return rows[0] ?? null;
        },

        async listRequests(client, { groupId, userId, direction = "all", status = null, limit = 25, offset = 0 }) {
            const params = [groupId];
            const where = ["group_id = $1"];
            if (direction === "incoming") {
                params.push(userId);
                where.push(`payer_user_id = $${params.length}`);
            } else if (direction === "outgoing") {
                params.push(userId);
                where.push(`recipient_user_id = $${params.length}`);
            }
            if (status) {
                params.push(status);
                where.push(`status = $${params.length}`);
            }
            const whereSql = where.join(" AND ");
            const totalRes = await client.query(
                `SELECT count(*)::int AS total FROM payment_service.payment_requests WHERE ${whereSql}`,
                params
            );
            params.push(limit, offset);
            const { rows } = await client.query(
                `SELECT * FROM payment_service.payment_requests
                 WHERE ${whereSql}
                 ORDER BY created_at DESC, id DESC
                 LIMIT $${params.length - 1} OFFSET $${params.length}`,
                params
            );
            return { rows, total: totalRes.rows[0]?.total ?? 0 };
        },

        async updateRequestStatus(client, { requestId, status, cancelledBy = null, cancelReason = null }) {
            const { rows } = await client.query(
                `UPDATE payment_service.payment_requests
                 SET status = $2,
                     cancelled_by = COALESCE($3, cancelled_by),
                     cancel_reason = COALESCE($4, cancel_reason),
                     version = version + 1,
                     updated_at = NOW()
                 WHERE id = $1
                 RETURNING *`,
                [requestId, status, cancelledBy, cancelReason]
            );
            return rows[0] ?? null;
        },

        async findAttemptByIdempotency(client, { paymentRequestId, clientAttemptId }) {
            const { rows } = await client.query(
                `SELECT * FROM payment_service.payment_attempts
                 WHERE payment_request_id = $1 AND client_attempt_id = $2
                 LIMIT 1`,
                [paymentRequestId, clientAttemptId]
            );
            return rows[0] ?? null;
        },

        async insertAttempt(client, data) {
            const { rows } = await client.query(
                `INSERT INTO payment_service.payment_attempts (
                    id, payment_request_id, group_id, payer_user_id, provider,
                    provider_order_id, client_attempt_id, amount_minor, currency,
                    checkout_mode, status
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'created')
                RETURNING *`,
                [
                    data.id,
                    data.paymentRequestId,
                    data.groupId,
                    data.payerUserId,
                    data.provider,
                    data.providerOrderId,
                    data.clientAttemptId,
                    data.amountMinor,
                    data.currency,
                    data.checkoutMode
                ]
            );
            return rows[0];
        },

        async getAttemptById(client, attemptId, { forUpdate = false } = {}) {
            const { rows } = await client.query(
                `SELECT * FROM payment_service.payment_attempts WHERE id = $1${forUpdate ? " FOR UPDATE" : ""}`,
                [attemptId]
            );
            return rows[0] ?? null;
        },

        async findAttemptByProviderOrderId(client, { provider, providerOrderId, forUpdate = false }) {
            const { rows } = await client.query(
                `SELECT * FROM payment_service.payment_attempts
                 WHERE provider = $1 AND provider_order_id = $2${forUpdate ? " FOR UPDATE" : ""}`,
                [provider, providerOrderId]
            );
            return rows[0] ?? null;
        },

        async updateAttemptStatus(client, { attemptId, status, failureCode = null, failureReason = null }) {
            const { rows } = await client.query(
                `UPDATE payment_service.payment_attempts
                 SET status = $2,
                     failure_code = COALESCE($3, failure_code),
                     failure_reason = COALESCE($4, failure_reason),
                     updated_at = NOW()
                 WHERE id = $1
                 RETURNING *`,
                [attemptId, status, failureCode, failureReason]
            );
            return rows[0] ?? null;
        },

        async insertWebhookEventIfNew(client, data) {
            const { rows } = await client.query(
                `INSERT INTO payment_service.payment_webhook_events (
                    provider, provider_event_id, event_type, provider_order_id,
                    provider_transaction_id, payload_sha256, signature_verified,
                    processing_status, event_occurred_at
                ) VALUES ($1,$2,$3,$4,$5,$6,TRUE,'received',$7)
                ON CONFLICT (provider, provider_event_id) DO NOTHING
                RETURNING *`,
                [
                    data.provider,
                    data.providerEventId,
                    data.eventType,
                    data.providerOrderId,
                    data.providerTransactionId,
                    data.payloadSha256,
                    data.eventOccurredAt
                ]
            );
            return rows[0] ?? null;
        },

        async getWebhookEventByProviderId(client, { provider, providerEventId }) {
            const { rows } = await client.query(
                `SELECT * FROM payment_service.payment_webhook_events
                 WHERE provider = $1 AND provider_event_id = $2
                 LIMIT 1`,
                [provider, providerEventId]
            );
            return rows[0] ?? null;
        },

        async updateWebhookEventStatus(client, { id, groupId = null, processingStatus, failureReason = null }) {
            const { rows } = await client.query(
                `UPDATE payment_service.payment_webhook_events
                 SET group_id = COALESCE($2, group_id),
                     processing_status = $3,
                     failure_reason = $4,
                     processed_at = NOW()
                 WHERE id = $1
                 RETURNING *`,
                [id, groupId, processingStatus, failureReason]
            );
            return rows[0] ?? null;
        },

        async findConfirmedTransactionForRequest(client, paymentRequestId) {
            const { rows } = await client.query(
                `SELECT * FROM payment_service.payment_transactions
                 WHERE payment_request_id = $1 AND status IN ('confirmed', 'refund_pending', 'refunded')
                 LIMIT 1`,
                [paymentRequestId]
            );
            return rows[0] ?? null;
        },

        async findTransactionByProviderTxId(client, providerTransactionId, { forUpdate = false } = {}) {
            const { rows } = await client.query(
                `SELECT * FROM payment_service.payment_transactions
                 WHERE provider_transaction_id = $1${forUpdate ? " FOR UPDATE" : ""}`,
                [providerTransactionId]
            );
            return rows[0] ?? null;
        },

        async insertTransaction(client, data) {
            const { rows } = await client.query(
                `INSERT INTO payment_service.payment_transactions (
                    payment_request_id, payment_attempt_id, group_id, payer_user_id, recipient_user_id,
                    expense_settlement_id, provider, provider_order_id, provider_transaction_id,
                    amount_minor, currency, sandbox_mode, status, webhook_event_id, settlement_sync_status
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,TRUE,'confirmed',$12,$13)
                RETURNING *`,
                [
                    data.paymentRequestId,
                    data.paymentAttemptId,
                    data.groupId,
                    data.payerUserId,
                    data.recipientUserId,
                    data.expenseSettlementId,
                    data.provider,
                    data.providerOrderId,
                    data.providerTransactionId,
                    data.amountMinor,
                    data.currency,
                    data.webhookEventId,
                    data.settlementSyncStatus
                ]
            );
            return rows[0];
        },

        async getTransactionById(client, txId, { forUpdate = false } = {}) {
            const { rows } = await client.query(
                `SELECT * FROM payment_service.payment_transactions WHERE id = $1${forUpdate ? " FOR UPDATE" : ""}`,
                [txId]
            );
            return rows[0] ?? null;
        },

        async updateTransactionSettlementSync(client, { id, syncStatus, confirmedAt = null }) {
            const { rows } = await client.query(
                `UPDATE payment_service.payment_transactions
                 SET settlement_sync_status = $2,
                     settlement_confirmed_at = COALESCE($3, settlement_confirmed_at)
                 WHERE id = $1
                 RETURNING *`,
                [id, syncStatus, confirmedAt]
            );
            return rows[0] ?? null;
        },

        async updateTransactionStatus(client, { id, status }) {
            const { rows } = await client.query(
                `UPDATE payment_service.payment_transactions SET status = $2 WHERE id = $1 RETURNING *`,
                [id, status]
            );
            return rows[0] ?? null;
        },

        async listTransactions(client, { groupId, status = null, limit = 25, offset = 0 }) {
            const params = [groupId];
            const where = ["group_id = $1"];
            if (status) {
                params.push(status);
                where.push(`status = $${params.length}`);
            }
            const whereSql = where.join(" AND ");
            const totalRes = await client.query(
                `SELECT count(*)::int AS total FROM payment_service.payment_transactions WHERE ${whereSql}`,
                params
            );
            params.push(limit, offset);
            const { rows } = await client.query(
                `SELECT * FROM payment_service.payment_transactions
                 WHERE ${whereSql}
                 ORDER BY created_at DESC, id DESC
                 LIMIT $${params.length - 1} OFFSET $${params.length}`,
                params
            );
            return { rows, total: totalRes.rows[0]?.total ?? 0 };
        },

        async findRefundByIdempotency(client, { paymentTransactionId, idempotencyKey }) {
            const { rows } = await client.query(
                `SELECT * FROM payment_service.payment_refunds
                 WHERE payment_transaction_id = $1 AND idempotency_key = $2
                 LIMIT 1`,
                [paymentTransactionId, idempotencyKey]
            );
            return rows[0] ?? null;
        },

        async findRefundByProviderRefundId(client, providerRefundId, { forUpdate = false } = {}) {
            const { rows } = await client.query(
                `SELECT * FROM payment_service.payment_refunds
                 WHERE provider_refund_id = $1${forUpdate ? " FOR UPDATE" : ""}`,
                [providerRefundId]
            );
            return rows[0] ?? null;
        },

        async sumActiveRefundsForTx(client, paymentTransactionId) {
            const { rows } = await client.query(
                `SELECT COALESCE(SUM(amount_minor), 0)::text AS total
                 FROM payment_service.payment_refunds
                 WHERE payment_transaction_id = $1 AND status IN ('requested', 'pending', 'processed')`,
                [paymentTransactionId]
            );
            return BigInt(rows[0]?.total || "0");
        },

        async sumProcessedRefundsForTx(client, paymentTransactionId) {
            const { rows } = await client.query(
                `SELECT COALESCE(SUM(amount_minor), 0)::text AS total
                 FROM payment_service.payment_refunds
                 WHERE payment_transaction_id = $1 AND status = 'processed'`,
                [paymentTransactionId]
            );
            return BigInt(rows[0]?.total || "0");
        },

        async insertRefund(client, data) {
            const { rows } = await client.query(
                `INSERT INTO payment_service.payment_refunds (
                    payment_transaction_id, payment_request_id, group_id, requested_by,
                    provider, provider_refund_id, idempotency_key, amount_minor, currency,
                    reason, status, processed_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
                RETURNING *`,
                [
                    data.paymentTransactionId,
                    data.paymentRequestId,
                    data.groupId,
                    data.requestedBy,
                    data.provider,
                    data.providerRefundId,
                    data.idempotencyKey,
                    data.amountMinor,
                    data.currency,
                    data.reason,
                    data.status,
                    data.status === "processed" ? new Date().toISOString() : null
                ]
            );
            return rows[0];
        },

        async updateRefundStatus(client, { id, status }) {
            const { rows } = await client.query(
                `UPDATE payment_service.payment_refunds
                 SET status = $2,
                     processed_at = CASE WHEN $2 = 'processed' THEN COALESCE(processed_at, NOW()) ELSE processed_at END,
                     updated_at = NOW()
                 WHERE id = $1
                 RETURNING *`,
                [id, status]
            );
            return rows[0] ?? null;
        },

        async insertAuditLog(client, { groupId, entityType, entityId, action, actorId = null, beforeState = null, afterState = null }) {
            await client.query(
                `INSERT INTO payment_service.payment_audit_logs (
                    group_id, entity_type, entity_id, action, actor_id, before_state, after_state
                ) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
                [groupId, entityType, entityId, action, actorId, beforeState, afterState]
            );
        },

        async insertOutboxEvent(client, { groupId, eventType, payload }) {
            await client.query(
                `INSERT INTO payment_service.payment_event_outbox (group_id, event_type, payload)
                 VALUES ($1,$2,$3)`,
                [groupId, eventType, payload]
            );
        },

        async enqueueReconciliationJob(client, { groupId, jobType, paymentTransactionId, refundId = null, expenseSettlementId = null, payload }) {
            // Omit RETURNING so SELECT RLS remains strictly service-scope only.
            await client.query(
                `INSERT INTO payment_service.payment_reconciliation_jobs (
                    group_id, job_type, payment_transaction_id, refund_id, expense_settlement_id, payload
                ) VALUES ($1,$2,$3,$4,$5,$6)
                ON CONFLICT DO NOTHING`,
                [groupId, jobType, paymentTransactionId, refundId, expenseSettlementId, payload]
            );
        },

        async getGroupSummaryForGrpc(client, { groupId, currency }) {
            const reqRes = await client.query(
                `SELECT count(*)::int AS cnt FROM payment_service.payment_requests
                 WHERE group_id = $1 AND currency = $2 AND status IN ('pending', 'processing')`,
                [groupId, currency]
            );
            const txRes = await client.query(
                `SELECT count(*)::int AS cnt, COALESCE(SUM(amount_minor), 0)::text AS vol
                 FROM payment_service.payment_transactions
                 WHERE group_id = $1 AND currency = $2 AND status IN ('confirmed', 'refund_pending', 'refunded')`,
                [groupId, currency]
            );
            const rfndRes = await client.query(
                `SELECT COALESCE(SUM(amount_minor), 0)::text AS vol
                 FROM payment_service.payment_refunds
                 WHERE group_id = $1 AND currency = $2 AND status = 'processed'`,
                [groupId, currency]
            );
            return {
                group_id: groupId,
                currency,
                pending_request_count: reqRes.rows[0]?.cnt ?? 0,
                confirmed_transaction_count: txRes.rows[0]?.cnt ?? 0,
                confirmed_volume_minor: txRes.rows[0]?.vol ?? "0",
                refunded_volume_minor: rfndRes.rows[0]?.vol ?? "0"
            };
        },

        async countUserPendingForGrpc(client, userId, groupId = null) {
            const params = [userId];
            const filter = groupId ? (params.push(groupId), " AND group_id = $2") : "";
            const reqRes = await client.query(
                `SELECT count(*)::int AS cnt FROM payment_service.payment_requests
                 WHERE (payer_user_id = $1 OR recipient_user_id = $1)
                   AND status IN ('pending', 'processing')${filter}`,
                params
            );
            const rfndRes = await client.query(
                `SELECT count(*)::int AS cnt FROM payment_service.payment_refunds r
                 INNER JOIN payment_service.payment_transactions t ON t.id = r.payment_transaction_id
                 WHERE (t.payer_user_id = $1 OR t.recipient_user_id = $1)
                   AND r.status IN ('requested', 'pending')${groupId ? " AND r.group_id = $2" : ""}`,
                params
            );
            const pendingRequests = reqRes.rows[0]?.cnt ?? 0;
            const pendingRefunds = rfndRes.rows[0]?.cnt ?? 0;
            return {
                has_pending: pendingRequests > 0 || pendingRefunds > 0,
                pending_requests_count: pendingRequests,
                pending_refunds_count: pendingRefunds
            };
        },

        async recordAccountLifecycleEvent(client, { eventId, userId, status, accountVersion, occurredAt }) {
            const ins = await client.query(
                `INSERT INTO payment_service.account_lifecycle_events (event_id, user_id, status, account_version, occurred_at)
                 VALUES ($1,$2,$3,$4,$5)
                 ON CONFLICT (event_id) DO NOTHING
                 RETURNING event_id`,
                [eventId, userId, status, accountVersion, occurredAt]
            );
            if (ins.rows.length === 0) {
                return { accepted: true, duplicate: true, stale: false };
            }
            const cur = await client.query(
                "SELECT account_version FROM payment_service.account_lifecycle_state WHERE user_id = $1 FOR UPDATE",
                [userId]
            );
            if (cur.rows.length > 0 && BigInt(cur.rows[0].account_version) >= BigInt(accountVersion)) {
                return { accepted: false, duplicate: false, stale: true };
            }
            await client.query(
                `INSERT INTO payment_service.account_lifecycle_state (user_id, status, account_version, last_event_id, occurred_at, updated_at)
                 VALUES ($1,$2,$3,$4,$5,NOW())
                 ON CONFLICT (user_id) DO UPDATE SET
                     status = EXCLUDED.status,
                     account_version = EXCLUDED.account_version,
                     last_event_id = EXCLUDED.last_event_id,
                     occurred_at = EXCLUDED.occurred_at,
                     updated_at = NOW()`,
                [userId, status, accountVersion, eventId, occurredAt]
            );
            return { accepted: true, duplicate: false, stale: false };
        }
    };
}
